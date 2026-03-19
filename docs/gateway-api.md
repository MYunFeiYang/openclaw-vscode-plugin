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
2. 发送 **`method: "connect"`** 的 `req`：`device`、`auth.token`、`scopes`（本扩展含 **`operator.read`**, **`operator.write`**, **`operator.admin`**）。
3. **`device`（v2）**：`deviceId` = **SHA256(32 字节 Ed25519 原始公钥) 的 hex**；`publicKey` = **原始公钥的 base64**；签名为对管道串 **`v2|deviceId|cli|cli|operator|<scopes>|signedAtMs|token|nonce`** 的 Ed25519 签名（base64）。详见 README「与 OpenClaw Gateway 的连接方式」。
4. 成功：**`type: "res", ok: true, payload.type === "hello-ok"`**，且 `id` 与 connect 请求一致。

## 本扩展使用的 Gateway API 子集

**会话列表与历史以 Gateway 为权威**：侧栏会话来自 **`sessions.list`**；切换会话时拉 **`chat.history`**（失败时尝试 **`sessions.preview`**）；新建 / 删除为 **`sessions.create`** / **`sessions.delete`**。扩展 **不** 再把会话持久化到 VS Code `workspaceState`；断开 WebSocket 后列表清空，Gateway 侧数据仍在。

**同步后默认选中哪条会话**：扩展在全局状态记住 **`openclaw.lastUiGatewaySessionKey`**（侧栏点击切换、发消息成功后会更新）。每次 `sessions.list` 成功后按顺序尝试：**记住的 key**（仍在列表中）→ **`sessions.list` 根字段**（若有 `activeSessionKey` / `currentSessionKey` 等）→ **`openclaw.pluginSessionKey`**（仍在列表中）→ **按 `updatedAt` 最近优先** 取列表第一项。列表展示顺序与默认选中逻辑一致（最近更新在前）。

| 步骤 | 方法 / 事件 | 说明 |
|------|-------------|------|
| 握手 | `connect`（`req`） | 含 device auth v2、token、scopes |
| 会话列表 | `sessions.list`（`req`） | 解析返回中的 `key` / `sessionKey`、`title` / `label`、`updatedAt` 等（实现见 `gatewaySessions.ts`） |
| 历史 | `chat.history`（`req`） | `sessionKey` + 可选 `limit`；失败时回退 **`sessions.preview`** |
| 新建会话 | `sessions.create`（`req`） | `params: { label }`；返回的 **`key`** 即 `sessionKey` |
| 删除会话 | `sessions.delete`（`req`） | `sessionKey`（或兼容字段名，见 `openclawService`） |
| 会话（兼容） | — | 若 `sessions.create` 报 **`unknown method`**，扩展可生成本地 **`openclaw-vscode-<hex>`** 作为 `sessionKey`（仍非 `main`） |
| 发消息 | `chat.send`（`req`） | `sessionKey`, `message`, `idempotencyKey` |
| 收回复 | `event: "chat"` | **`payload.state === "final"`** 时从 `payload.message` 取正文；代码中对 `agent`、`session.message` 等有兜底解析 |

## HTTP（非聊天主路径）

- **`testConnection()`**：`POST /v1/chat/completions`（OpenAI 兼容小请求）用于探测；**404** 仅表示未开 HTTP 补全端点，**不阻止** WebSocket 聊天。
- 用户聊天 **不** 走 HTTP；需 WebSocket 已连接并成功 `connect`。

## 未使用 / 需注意

- 本扩展 **未** 使用官方列表外的 **`chat.run`** 等方法名（若文档或旧 fork 提到，与主仓库 `BASE_METHODS` 核对）。
- 若你连接的进程返回大量 **`unknown method`**，应以 **该进程实际 handler 表** 为准；主仓库列表仅作「完整 Gateway」参考。
- 自动补全（`autocompleteProvider`）发送的 JSON 与标准 Gateway 帧 **可能不一致**，需与目标 Gateway 能力单独核对。

## 相关官方广播事件（参考）

Gateway 还会广播 `GATEWAY_EVENTS` 中的多种事件（如 `agent`, `session.message`, `session.tool`, `sessions.changed` 等）。本扩展聊天路径主要消费 **`chat`**（终态）。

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
