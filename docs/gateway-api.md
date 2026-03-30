# OpenClaw Gateway API（与本扩展的对照）

本页说明 **官方 OpenClaw Gateway** 的权威来源，以及 **本 VS Code 扩展实际使用** 的方法与事件子集。实现细节以 [`src/services/openclawService.ts`](../src/services/openclawService.ts) 为准。

## 权威来源

| 内容 | 链接 |
|------|------|
| 已登记 RPC 方法（`BASE_METHODS` + 各 channel 的 `gatewayMethods`） | [openclaw/openclaw `src/gateway/server-methods-list.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-methods-list.ts) |
| Scope 与 method 映射 | [`src/gateway/method-scopes.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/method-scopes.ts) |
| 帧格式、idempotency 等 | [Gateway Protocol](https://docs.openclaw.ai/gateway/protocol) |

协议约定：帧的 `type` 为 `event`、`req` 或 `res`；带侧效应的请求（如 `chat.send`）应携带 **`idempotencyKey`**（本扩展用与 `req.id` 相同的字符串）。

## WebSocket 握手（简要）

1. 连接 `ws://{host}:{port}` 后等待 **`event: "connect.challenge"`**（`nonce`, `ts`）。
2. 发送 **`method: "connect"`** 的 `req`：`device`、`auth.token`、`scopes`（本扩展含 **`operator.read`**, **`operator.write`**, **`operator.admin`**）、**`caps: ["tool-events"]`**（否则 `chat.send` 不会 `registerToolEventRecipient`，工具步骤不到本连接）。
3. **`device`（v2）**：`deviceId` = **SHA256(32 字节 Ed25519 原始公钥) 的 hex**；`publicKey` = **原始公钥的 base64**；签名为对管道串 **`v2|deviceId|cli|cli|operator|<scopes>|signedAtMs|token|nonce`** 的 Ed25519 签名（base64）。详见 README「与 OpenClaw Gateway 的连接方式」。
4. 成功：**`type: "res", ok: true, payload.type === "hello-ok"`**，且 `id` 与 connect 请求一致。

## 本扩展使用的 Gateway API 子集

**会话列表与历史以 Gateway 为权威**：侧栏会话来自 **`sessions.list`**；切换会话时拉 **`chat.history`**（失败时尝试 **`sessions.preview`**）；新建 / 删除为 **`sessions.create`** / **`sessions.delete`**。扩展 **不** 再把会话持久化到 VS Code `workspaceState`；断开 WebSocket 后列表清空，Gateway 侧数据仍在。

**同步后默认选中哪条会话**：扩展在全局状态记住 **`openclaw.lastUiGatewaySessionKey`**（侧栏点击切换、发消息成功后会更新）。每次 `sessions.list` 成功后按顺序尝试：**记住的 key**（仍在列表中）→ **`sessions.list` 根字段**（若有 `activeSessionKey` / `currentSessionKey` 等）→ **`openclaw.pluginSessionKey`**（仍在列表中）→ **按 `updatedAt` 最近优先** 取列表第一项。列表展示顺序与默认选中逻辑一致（最近更新在前）。

| 步骤 | 方法 / 事件 | 说明 |
|------|-------------|------|
| 握手 | `connect`（`req`） | 含 device auth v2、token、scopes、**`caps` 含 `tool-events`**（侧栏工具过程依赖此项） |
| 会话事件（工具过程） | `sessions.subscribe` / `sessions.unsubscribe`（`req`） | 连接成功后订阅，**否则收不到 Gateway 镜像的 `session.tool`**；断开时取消订阅 |
| 会话列表 | `sessions.list`（`req`） | 解析返回中的 `key` / `sessionKey`、`displayName` / `title` / `label`、`updatedAt` 等；优先请求 **`includeDerivedTitles`** / **`includeLastMessage`**（OpenClaw 会从 transcript 推导标题/末条预览，按会话读盘，大仓库请配合 `limit`）。另有 **`preview` / `snippet` / `lastMessage` 等** 字段会下发 Webview。侧栏 **持久化总结** 存 `openclaw.sessionSummaryLabels`，并尽力 **`sessions.patch`** 写回 **`label`**（与官方 `SessionsPatchParamsSchema` 一致）。 |
| 历史 | `chat.history`（`req`） | `sessionKey` + 可选 `limit`；失败时回退 **`sessions.preview`** |
| 新建会话 | `sessions.create`（`req`） | **`allocatePluginSessionKey`**（`params: { label }` / `displayName` 回退等）：侧栏「新建」会先 `reset` 再调用；可选 **`agentId`**（多 Agent 部署；与侧栏「智能体」下拉一致，见 **`agents.list`**）。**连接后**若尚无持久化 `pluginSessionKey`，扩展会先 **`sessions.list`** 按与侧栏相同规则**复用已有会话**，**不会**在已有会话时自动 create；仅列表空或 list 失败时才 `sessions.create`。返回的 **`key`** 即 `sessionKey` |
| Agent 列表 | `agents.list`（`req`） | 侧栏「新会话」列选智能体；`defaultId` 与 `agents[]`（`id` / `name` / `workspace`）。**已创建的会话无法在插件侧改绑 Agent**（官方 `sessions.patch` 无 `agentId`）；仅 **`sessions.create`** 可带 `agentId`。需 Gateway 实现该方法（OpenClaw 官方 `AgentsListResultSchema`）。 |
| 删除会话 | `sessions.delete`（`req`） | `sessionKey`（或兼容字段名，见 `openclawService`）。**本地占位** `openclaw-vscode-<16位hex>` 不调用 RPC；若 RPC 报「会话不存在」亦视为成功并刷新列表。**侧栏删除**仅限本扩展创建过的 key（持久化 **`openclaw.extensionCreatedSessionKeys`** + 上述 fallback 模式）；其它 Gateway 会话不可从 VS Code 侧栏删。 |
| 会话（兼容） | — | 若 Gateway **未实现** `sessions.create`（或错误文案被识别为「方法不存在」），扩展会生成本地 **`openclaw-vscode-<hex>`** 占位；**多数正式 Gateway 不会接受该 key**，`chat.send` 可能失败。**请升级**至官方 [`server-methods-list.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-methods-list.ts) 中含 **`sessions.create`** 的版本。 |
| 发消息 | `chat.send`（`req`） | `sessionKey`, `message`, `idempotencyKey`（**不含**根级 `agentId`；Agent 由会话在 **`sessions.create`** 时绑定）。本扩展将 workspace 上下文包在 `[Context]`，用户话在 `[User]`；侧栏 **Plan** 模式开启时再在 `[User]` 前插入 plan 向 system（**Agent** 不注入）。**执行计划**跟进而非普通发消息时另注入「执行阶段」system，与 plan 向指令互斥。 |
| 停止回复 | `chat.abort`（`req`） | `sessionKey` 必填，`runId` 可选（`logs-chat.ts` / `ChatAbortParamsSchema`）。侧栏 **「停止」** 在清理本地 pending 前 **await** 此 RPC；无 `runId` 时仍发 abort（依赖 Gateway 按会话处理）。 |
| 收回复 | `event: "chat"` | **`payload.state === "final"`** 时从 `payload.message` 取正文；代码中对 `agent`、`session.message` 等有兜底解析 |

### 与官方文档：中间态有没有「写进文档」？

| 来源 | 对「聊天中间态」的说明程度 |
|------|---------------------------|
| [Gateway Protocol](https://docs.openclaw.ai/gateway/protocol) | 约定 `type:"event"` 帧与 connect / 方法面；**未**逐项定义 `event:"chat"` 的 `payload.state`（如 `delta` / `final`）字段表。 |
| [WebChat](https://docs.openclaw.ai/web/webchat) | 写明经 WebSocket 使用 `chat.send`、`chat.history` 等；**未**展开流式事件 JSON。 |
| **权威实现** | OpenClaw 仓库 [`src/gateway/server-chat.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-chat.ts)（`emitChatDelta` / `emitChatFinal`）、协议 TypeBox：[`src/gateway/protocol/schema.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/protocol/schema.ts)。 |

因此：**不能单靠 docs.openclaw.ai 逐字「验收」中间态**；与官方一致是指与 **当前主仓库 Gateway 行为**一致。本扩展已按 `server-chat.ts` 消费 **`chat.state === "delta"`**（累计正文）、**`final` / `error`**，并做 **`agent`（`assistant` / `lifecycle` / `tool`）** 与 **`session.tool`**、`chat.send` **ack** 的侧栏展示与回退（见 `openclawService.ts`）。

### 仍可能和 Web / 官方行为不一致的地方（不是文档笔误，是机制限制）

1. **`chat` delta 的 `dropIfSlow`**：官方实现可对 delta 广播 **丢帧**；侧栏可能比 Web 少几帧。扩展已用 **`agent` + `stream === "assistant"`** 的 `data.text` / `content` 做 **onDelta 回退**（仅推变长的文本，避免短片段覆盖）。
2. **工具过程是否到你这条连接**：`chat.send` 路径下，Gateway 仅在 connect **`caps` 含 `tool-events`** 时于 `onAgentRunStart` 调用 **`registerToolEventRecipient`**，否则 **`agent` `stream: "tool"`** 不会投递到本连接（见 `server-methods/chat.ts`）。镜像 **`session.tool`** 另需 **`sessions.subscribe`**（`sessionEventSubscribers`）；本扩展已带 **`tool-events`**，并 best-effort **`sessions.subscribe`** / 断开时 **`sessions.unsubscribe`**。
3. **`sessions.messages.subscribe`**：用于按会话订阅 **`session.message`** 等（`params: { key }`）。聊天「过程」里的工具行主要来自 **`session.tool`** + 上述 **`sessions.subscribe`**；若仍需与 Web 完全一致的消息流，可再评估是否增加 `sessions.messages.subscribe`。
4. **`session.message`**：扩展**仅**用于续期超时（`bumpChatTimeout`），**不再**用其正文结束 pending，避免「实时侧空/短、而 `chat.history` 已是全文」的错序；**收尾以 `event:chat` / `event:agent` 终态**（及流式累计）为准。

### 「思考链 / reasoning」是否在文档里要求展示？

官方公开文档 **未** 规定客户端必须展示模型私有「思考」字段；若 Gateway 把推理放在 **独立字段**（不进 `message.content` / `data.text`），侧栏**不会**显示——除非后续协议与 Web 一致暴露同一字段，再在插件里单独接。

---

## 连接测试（与 `connect` 同路径）

- **`probeGatewayWebSocket()`**：临时 WebSocket，与正式 **`connect()`** 相同的 `connect.challenge` → `connect` → `hello-ok` 握手（`connect({ ephemeral: true, … })`），成功后关连接；**不**走 HTTP。
- 用户聊天需持久 WebSocket 已连接并成功 `connect`（含 `sessions.create` / `sessions.subscribe` 等后续步骤）。

### 与官方实现对齐：`tick` 保活（已对照主仓库）

以下与 **OpenClaw 主仓库**当前实现一致，便于区分「扩展行为」与「CLI / Control UI 所用 `GatewayClient`」。

| 位置 | 行为 |
|------|------|
| **Gateway** [`server-maintenance.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-maintenance.ts) | 每 **`TICK_INTERVAL_MS`**（[`server-constants.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-constants.ts)，默认 **30s**）`broadcast("tick", { ts }, { dropIfSlow: true })`，注释为 *periodic keepalive*。 |
| **官方 WebSocket 客户端** [`src/gateway/client.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/client.ts) | `hello-ok` 后使用 `policy.tickIntervalMs`（默认 30s）；收到 **`event === "tick"`** 时更新 `lastTick`；若超过约 **`2 * tickIntervalMs`** 未收到 tick 则 **`ws.close(4000, "tick timeout")`**（**客户端主动**断线）。 |
| **本扩展** `openclawService.ts` | 对未单独处理的 **`type: "event"`** 直接忽略（**含 `tick` / `health` / `heartbeat` 广播**），**不**实现与官方相同的 tick 超时断线。 |

因此：**浏览器 Web UI**（若走官方 client + tick 监听）与 **VS Code 扩展**在「是否因长时间无 `tick` 而自断」上**可以表现不同**；扩展也不会因 `dropIfSlow` 丢 tick 而触发官方 client 那种 watchdog。两边仍是**不同 WebSocket 连接**；一端断线不代表另一端断线。

Gateway 侧 **握手超时** 与 [`handshake-timeouts.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/handshake-timeouts.ts) 默认 **10s**（`OPENCLAW_HANDSHAKE_TIMEOUT_MS` 可覆盖）对齐；本扩展连接阶段 **`options.timeoutMs` 默认 10s**（`connect({ ephemeral: true })` 用于设置页探测时为 15s）。

## 未使用 / 需注意

- 本扩展 **未** 使用官方列表外的 **`chat.run`** 等方法名（若文档或旧 fork 提到，与主仓库 `BASE_METHODS` 核对）。
- 若你连接的进程返回大量 **`unknown method`**，应以 **该进程实际 handler 表** 为准；主仓库列表仅作「完整 Gateway」参考。
- 自动补全（`autocompleteProvider`）发送的 JSON 与标准 Gateway 帧 **可能不一致**，需与目标 Gateway 能力单独核对。

## 相关官方广播事件（参考）

Gateway 还会广播 `GATEWAY_EVENTS` 中的多种事件（如 `agent`, `session.message`, `session.tool`, `sessions.changed` 等）。本扩展聊天路径消费 **`chat` 终态** 完成一轮回复；并在等待期间将 **`chat.state === "delta"`** 的累计正文推到侧栏流式展示，并合并 **`agent`（assistant / lifecycle / tool）**、**`session.tool`**、**`chat.send` ack** 等到可折叠「过程」时间轴。**与官方 Web 的观感是否完全一致**，还受 **`dropIfSlow`、runId 定向的 `agent` tool 是否投递到本连接** 等影响；工具过程依赖 **`sessions.subscribe` + `session.tool`**（扩展已订阅），详见上节。

---

## 聊天超时：扩展端 vs Gateway

- **扩展**在本地为每次 `chat.send` 维护一个**空闲超时**（默认 **600 秒**，设置项 **`openclaw.chatResponseTimeoutSeconds`**）。若在窗口内**一直收不到**终态 `event`（或等价的 `res` 正文），会报 **「OpenClaw 响应超时」**；这与 Gateway **是否仍在后台跑工具/模型**无关——扩展**看不到**服务端队列，只能看 **WebSocket 上是否还有帧推进**。
- 若在长任务期间 Gateway 会周期性下发 **进行中** 的 `chat` / `agent`（非 `error`、非终态）或 `session.message` 等帧，扩展会 **重置** 该计时器，避免「其实还在跑却被 60s 误杀」的旧行为。
- **若任务长于超时且中间没有任何事件**：请在设置里**加大** `openclaw.chatResponseTimeoutSeconds`，或在 **OpenClaw / Gateway 侧**对长运行任务下发 **进度类事件**（或尽快返回可解析的流式/中间状态），以便扩展重置计时。

---

## 「项目上下文」谁负责？（对照 OpenClaw 官方文档）

下面与官方说明一致，便于你和 Gateway 维护者对齐预期。

### OpenClaw 里的「项目」= **Agent Workspace**（在 Gateway 所在机器上）

官方 [Agent workspace](https://docs.openclaw.ai/concepts/agent-workspace)：

- **Workspace** 是 agent 的「家」：**文件类工具**（read / write / edit / exec 等）的默认 **cwd** 与 **相对路径**都相对这个目录解析。
- 默认位置多为 **`~/.openclaw/workspace`**（可在 `~/.openclaw/openclaw.json` 里用 `agent.workspace` 等配置覆盖；多 agent 时每个 agent 可有独立 `workspace`，见 [Multi-Agent Routing](https://docs.openclaw.ai/concepts/multi-agent)）。

官方 [Context](https://docs.openclaw.ai/concepts/context)：

- 每次 run 的 **system prompt** 会注入 **Project Context**：`AGENTS.md`、`SOUL.md`、`USER.md` 等 **来自上述 Agent Workspace**，并按 `bootstrapMaxChars` / `bootstrapTotalMaxChars` 截断。
- **不是**从 VS Code 扩展自动同步你本机「当前打开的工程」。

因此：你在聊天里说「分析这个项目」，若 **未改 Gateway 配置**，模型眼里的「工作区」通常是 **`~/.openclaw/workspace`（或当前 agent 的 workspace）**，容易和你 IDE 里的仓库 **不是同一棵树**——这与扩展是否传了 `Context workspace root` **不矛盾**：扩展只是在 **字符串里写了路径**，OpenClaw 的 **注入文件 + 默认工具 cwd** 仍由 **服务端 workspace** 决定。

### OpenClaw 侧可以怎么处理（文档级建议）

| 做法 | 说明 |
|------|------|
| **把 Agent Workspace 指到你的代码仓** | 在 `openclaw.json` 把 `agent.workspace`（或 `agents.list[].workspace`）设为你要分析的 **项目根**（与 Gateway 同机或可访问路径）。这样 **bootstrap 注入 + read/exec 相对路径** 都落在该仓库。 |
| **多 agent：单独一个「写代码」agent** | 例如 `agents.list` 里增加 `id: "vscode"`，`workspace: "/path/to/repo"`，再用 [bindings](https://docs.openclaw.ai/concepts/multi-agent) 把 WebChat/某入口绑到该 agent（若你的部署支持按来源路由）。 |
| **依赖工具 + 绝对路径** | [Agent workspace](https://docs.openclaw.ai/concepts/agent-workspace) 说明：相对路径相对 workspace，**绝对路径**可访问盘上其它位置（除非 [sandbox](https://docs.openclaw.ai/gateway/sandboxing) 限制）。扩展在 message 里写的 **`Context workspace root`** 可指导模型用 **read 工具读绝对路径**；是否允许取决于 Gateway 的 **sandbox / tool policy**。 |
| **自查当前到底注入了啥** | 在会话里发 **`/context list`** 或 **`/context detail`**（见 [Context](https://docs.openclaw.ai/concepts/context)），看 **Workspace:** 与 **Injected workspace files** 是否是你期望的目录。 |

### 本扩展（客户端）

| 责任方 | 内容 |
|--------|------|
| **本扩展** | `chat.send` 的 **`message`** 中带：**当前文件、选区、`Context workspace root`（= `workspaceFolders[0]` 的绝对路径）、采样路径列表**。 |
| **Gateway / Agent** | Project Context 与工具 cwd 仍由 **OpenClaw workspace** 决定；同机时可用 **`read` + 绝对路径** 对齐 IDE 工程（见 [`same-host-simplification.md`](./same-host-simplification.md)）。 |
