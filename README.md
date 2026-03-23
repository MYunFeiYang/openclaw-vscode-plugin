# OpenClaw VSCode Plugin

VSCode 插件：连接远程 OpenClaw 服务，提供 Cursor 风格的 AI 对话与实时代码补全。

## 功能

- **右侧主界面 + 左侧活动栏图标**：主 UI 在 **辅助侧栏 / Secondary Side Bar**（`viewsContainers.secondarySidebar`），内含 **「会话」|「聊天」|「设置」** 三个标签页。**设置** 中可改 **Host / Port / Token**，**测试连接**（与「连接」相同 WebSocket 握手，不必先保存）与 **保存到设置**（写入 `openclaw.*` 用户配置）。因辅助侧栏**不会**出现在左侧活动栏，另在 **活动栏** 增加同名图标容器（`openclawNodeActivity`），树中一项 **「在右侧打开 OpenClaw」** 可聚焦右侧视图。需 **VS Code ≥ 1.93**（或支持该能力的 Cursor 版本）。
- **会话以 OpenClaw Gateway 为准**：列表来自 **`sessions.list`**，消息历史来自 **`chat.history`**（失败时尝试 **`sessions.preview`**）；发消息使用当前会话的 **`sessionKey`** 调用 **`chat.send`**。断开连接后侧栏列表会清空，Gateway 上数据仍在。新建/删除会话分别走 **`sessions.create`** / **`sessions.delete`**。**侧栏仅允许删除由本扩展创建的会话**（含本地 fallback `openclaw-vscode-<16位hex>`）：扩展在分配/新建会话时把 key 记入全局状态 **`openclaw.extensionCreatedSessionKeys`**（有上限，见 `openclawService`）；其它来源（如 Web / CLI 的 `main` 等）不可从侧栏删除，需在对应端管理。侧栏会话名：按对话内容做 **抽取式总结**（首末轮用户问题 + 首条助手摘要等，见 `sessionSummaryLabel.ts`），写入 **`openclaw.sessionSummaryLabels`** 持久化，并在连接 Gateway 时尽力 **`sessions.patch`** 同步 **`label`**；列表同步时带 **`includeDerivedTitles`** / **`includeLastMessage`**（若 Gateway 支持）以利用服务端推导标题。
- **Agent / Plan 模式**：聊天页头 **Agent / Plan** 分段切换（写入 **`openclaw.chatPlanMode`** globalState，仅表示是否 Plan；**Agent** 为默认对话模式）。选 **Plan** 后，本条 `chat.send` 会注入计划向 system 说明。**尚未执行/取消当前计划时**再发 Plan 消息 → 自动按 **「修订当前草案」** 注入指令，并**覆盖**同一份待执行文件；**执行计划或取消后**再发 → **新建**文件。新文件名形如 **`plan-{摘要}-yyMMdd-HHmm-{6位指纹}.md`**（摘要最多约 36 字；时间不含秒；指纹为会话短后缀，旧版 14 位文件仍会在本会话下列出）。**不会自动抢占编辑区**；有待执行计划时，输入框上方显示 **「执行计划」**（可随时执行，不必先打开文件）、**「查看计划」**（在主编辑区打开 `.openclawPlan` 稿）与 **「放弃计划」**（不执行、收起待办，与标题栏「取消计划编辑」一致）。亦可使用 OpenClaw 视图**标题栏**的运行图标（与命令 **`OpenClaw: 执行计划（从编辑区）`** 相同）。**「查看计划」** 在多条历史文件时可能 QuickPick；命令 **`OpenClaw: 查看计划（.openclawPlan）`** 可列出工作区内全部计划。**执行计划**始终针对**当前待执行**那一份；发送后扩展会注入「执行阶段」提示（避免模型在会话历史影响下仍只出计划），并**自动切回 Agent**，下一条消息默认按对话/执行而非再出计划稿。若不想提交到仓库，可在 `.gitignore` 中加入 `.openclawPlan/`。
- **停止生成**：助手流式输出或等待首包时可点 **「停止」**。扩展会调用 Gateway **`chat.abort`**（`sessionKey` + 已知时的 `runId`，见 OpenClaw `ChatAbortParamsSchema`），并结束侧栏等待；若 Gateway 版本过旧或 RPC 失败，仍会本地停止并打日志。
- **实时补全**：基于 WebSocket 的 Inline 代码补全，可配置节流
- **连接配置**：默认 **`127.0.0.1:18789`**，并带 **默认 Token**（与仓库 `package.json` 中 `openclaw.apiKey` 一致，可按环境在「设置」或 `settings.json` 覆盖）。亦可改 **设置 → OpenClaw** 中的 `openclaw.host` / `openclaw.port` / `openclaw.apiKey`

## 技术栈

- **插件**：TypeScript、VSCode Extension API
- **前端**：Vue 3（Composition API）、Element Plus、Vite、Pinia

## 作为独立项目

本目录是 **独立的 Git 仓库**（仅跟踪插件代码）。请用 Cursor / VS Code **直接打开本文件夹**，或双击 / 打开仓库内的 **`openclaw-plugin.code-workspace`**，这样源代码管理里只会出现本插件的提交。

若你本地仍把插件放在更大的 `workspace` 目录下使用，上一级可能还有 **`OpenClaw-Plugin.code-workspace`**（仅包含 `openclaw-vscode-plugin` 子文件夹），用它可以避免把外层无关文件当成同一 Git 项目。

## 安装与运行

```bash
# 安装依赖
npm install
npm run install:webview

# 编译扩展并构建 Webview
npm run compile
npm run build:webview

# 在 VS Code 中按 F5：会先跑默认生成任务（compile + build:webview），再启动扩展开发主机
```

**说明**：VS Code **不会**在 F5 时自动编译，除非配置了 `preLaunchTask`。本仓库已在 **`.vscode/launch.json`** 里挂上 **`Prepare Extension (compile + webview)`**（见 **`.vscode/tasks.json`**），每次调试前都会重新编译 TS 并打包 Webview。若只改 `.ts`、想加快迭代，可另开终端跑 **`npm run watch`**，在扩展开发窗口里 **Developer: Reload Window** 即可加载新 `out/`；**改了 Vue/Webview** 仍需再执行 **`npm run build:webview`** 或再 F5（会触发完整 prepare 任务）。

### 打包为 `.vsix`（安装到正式 VS Code 里测）

```bash
npm install
npm run install:webview   # 首次或 clone 后需要；构建 Webview 依赖此目录
npm run pack              # 等价于 vsce 执行一次 vscode:prepublish（compile + build:webview）后打 VSIX
```

生成 **`openclaw-vscode-<version>.vsix`**（仓库根目录）。在 VS Code：**扩展** → 右上角 `⋯` → **从 VSIX 安装…**，选该文件后**重载窗口**。

说明：

- **`npm run pack`** 会先通过 npm **`prepack`** 删除仓库根目录下旧的 **`*.vsix`**（脚本：`npm run clean:vsix`），再打新包，避免堆积。
- **`npm run pack`** 还会执行 `scripts/set-pack-version.mjs`，把 `package.json` 的 **`version` 写成当前时间戳**（形如 `0.1.0-20260318153045`，满足 semver），再调用 `vsce package`。打包后若不想提交该版本号，请自行 `git checkout package.json` 或改回。
- **不要**在 `npm run pack` 前再手动跑一遍 `npm run vscode:prepublish`：`vsce package` 自己会执行，重复跑会多做一遍完整编译与 Webview 构建。
- 需要全量清理产物时：**`npm run clean`**（`*.vsix` + `out/` + `webview-ui/dist`）；只删 VSIX：**`npm run clean:vsix`**。
- 发布到 Marketplace 前建议补 **`LICENSE`** 并从 `pack` 脚本里去掉 `--skip-license`（当前为本地打包方便）。
- 若尚未配置远程仓库，`package.json` 里也没有 `repository`，`pack` 已带 `--allow-missing-repository --no-rewrite-relative-links`，避免 README 里相对链接触发 vsce 报错。
- **F5 调试正常、安装 VSIX 后侧边栏报 “no data provider”**：多半是打包结果里缺运行时依赖 `ws`，扩展在加载阶段就失败了。源码已改为**仅在 Connect 时**再加载 `ws`，保证 `activate` 能跑完、侧边栏能注册；同时 **`.vscodeignore` 不要在扩展根目录写 `node_modules/**`**，否则 vsce 打好的包会丢 `node_modules/ws`。可用 `unzip -l *.vsix | grep node_modules/ws` 自检。

**若出现 `command '...' already exists`**：通常是两个扩展注册了同一命令 ID。本仓库已使用 **`openclawNode.*`** 命令与视图 **`openclawNode.main`**（右侧 Webview）、**`openclawNode.activityLauncher`**（左侧活动栏树），避免与仍使用 `openclaw.*` 的旧版/其他 OpenClaw 扩展冲突。若仍报错，在扩展视图里**禁用**重复安装的同类扩展后重载窗口。

## 配置

在 VSCode 设置中搜索 `OpenClaw`，或通过插件设置页配置：

| 配置项 | 说明 | 默认值 |
|--------|------|--------|
| `openclaw.host` | OpenClaw Gateway 地址 | `127.0.0.1` |
| `openclaw.port` | 端口 | `18789` |
| `openclaw.apiKey` | Gateway Token（与 connect 一致） | 见 `package.json` 默认项（可改） |
| `openclaw.temperature` | 模型温度 (0–1) | `0.2` |
| `openclaw.maxContextLength` | 最大上下文长度 | `4096` |
| `openclaw.enableAutocomplete` | 是否启用实时补全 | `true` |
| `openclaw.autocompleteDelay` | 补全请求节流（毫秒） | `300` |
| `openclaw.chatResponseTimeoutSeconds` | `chat.send` 空闲超时（秒）；收到进行中 `chat`/`agent`/`session.message` 时会重置计时 | `600` |

---

## 与 OpenClaw Gateway 的连接方式（与源码一致）

权威方法列表见 OpenClaw 仓库 [`src/gateway/server-methods-list.ts`](https://github.com/openclaw/openclaw/blob/main/src/gateway/server-methods-list.ts)；协议说明见 [Gateway Protocol](https://docs.openclaw.ai/gateway/protocol)。**更完整的插件侧对照表**见本仓库 [`docs/gateway-api.md`](docs/gateway-api.md)。

### 基础地址

- **HTTP**：`http://{host}:{port}`（可选探测，见下）
- **WebSocket**：`ws://{host}:{port}`（根路径，**聊天与握手均在此**）

### WebSocket 帧

- **请求**：`{ type: "req", id, method, params }`
- **响应**：`{ type: "res", id, ok, payload | error }`
- **事件**：`{ type: "event", event, payload, ... }`

### WebSocket 握手（connect）

1. 连接后**先等待** `event: "connect.challenge"`，`payload: { nonce, ts }`。
2. 发送 **`method: "connect"`** 的 `req`，其中（与 [`openclawService.ts`](src/services/openclawService.ts) 一致）：
   - `client`: `{ id: "cli", version, platform: "macos", mode: "cli" }`
   - `role`: `"operator"`
   - `scopes`: **`["operator.read", "operator.write", "operator.admin"]`**（`chat.send` 等需 write；含 admin 与官方 scope 策略一致）
   - **`caps`**: **`["tool-events"]`**（官方 `GATEWAY_CLIENT_CAPS.TOOL_EVENTS`）。未带此项时，Gateway 不会在 `chat.send` 后把你的连接登记为工具事件接收方，侧栏「过程」里往往只有 `Gateway · started` / `运行 · start|end`，**看不到具体工具名**。
   - `auth`: `{ token }`（对应设置项 `openclaw.apiKey`）
   - **`device`**（device auth v2）：
     - **`device.id`**：`SHA256(rawEd25519PublicKey32Bytes)` 的 **64 位 hex**
     - **`device.publicKey`**：**32 字节原始公钥** 的 **base64**（非 PEM、非 SPKI 整段）
     - **`device.signature`**：对 UTF-8 字符串 **`v2|deviceId|cli|cli|operator|<scopes>|signedAtMs|token|nonce`**（scopes 为逗号拼接的上述三项）做 **Ed25519** 签名后的 base64
     - **`device.signedAt`**：与签名串中的 `signedAtMs` 一致（通常用 challenge 的 `ts`）
     - **`device.nonce`**：与 challenge 的 `nonce` 一致
3. 私钥为 **PKCS#8 DER**，保存在 VS Code **Secret Storage**（`openclaw.devicePrivateKey`），保证配对设备身份稳定。
4. 成功：`type: "res", ok: true, payload.type: "hello-ok"`，且 `id` 与 connect 请求一致。**握手失败不会回退 HTTP**；Connect 仅以 WS 结果为准。

### 连接成功后的会话与聊天

- **hello-ok 后 `ensurePluginSessionKey`**：若已有持久化的 **`openclaw.pluginSessionKey`**（或内存中的当前 key），直接复用。若**没有**（例如首次连接或已清空该状态），则先 **`sessions.list`**，按与侧栏同步相同的优先级选用已有会话（**`openclaw.lastUiGatewaySessionKey`** → Gateway 的 active → 列表最近更新项等），**不会**在已有会话时无故新建。仅当列表**为空**或 list **失败**时，才走 **`allocatePluginSessionKey`**（**`sessions.create`** 的 `label` / `displayName` 回退、再本地 **`openclaw-vscode-<hex>`** fallback）。侧栏「新建会话」会先 **`resetPluginChatSession`** 再 **`allocatePluginSessionKey`**，与上述「连接后补 key」区分开。
- **`chat.send`**：`sessionKey`、`message`、`idempotencyKey`（与本次 `req` 的 `id` 一致即可）。侧效应方法需 idempotency，与官方一致。
- **收稿**：优先等待 **`event: "chat"`** 且 **`payload.state === "final"`**，从 `payload.message` 解析正文（并兼容 `agent` / `session.message` 等兜底）。**聊天不经过 HTTP**。

### 设置页「测试连接」（与真实连接同逻辑）

- **`probeGatewayWebSocket()`**：另开**临时** WebSocket，走与侧栏「连接」**完全相同**的握手（`connect.challenge` → `connect` → `hello-ok`），成功后立即关闭，**不写入** `this.ws`，不影响已有连接。可用表单里的 Host/Port/Token，**不必先保存**。
- **`getConnectionStatus()`** 仅反映是否已完成侧栏「连接」（持久 WS + hello-ok 后的会话步骤）；与测试是否通过无关。

---

## 与 OpenClaw 的通讯协议（历史草稿 / 非 Gateway 形态）

以下 **HTTP `/health`、`/chat`、补全用 `ws://.../openclaw/ws`** 等描述为**早期或自定义后端**草稿，**与当前对接官方 Gateway 的实现不一致**。实际 Gateway 补全与对话以本节上方及 [`docs/gateway-api.md`](docs/gateway-api.md) 为准。

### 基础地址（历史说明）

- **HTTP**：`http://{host}:{port}`
- **WebSocket**：`ws://{host}:{port}`（Gateway 无 `/openclaw/ws` 前缀）

---

### 1. HTTP 接口（历史草稿，非当前 Gateway 聊天路径）

#### 1.1 健康检查（连接测试）

- **草稿中的 URL**：`{httpBase}/health` — **当前扩展未用 HTTP 做连接测试**；请以 WebSocket `connect` 握手为准（与 `probeGatewayWebSocket` / 侧栏「连接」一致）。

#### 1.2 对话

- **草稿中的 URL**：`{httpBase}/chat` — **当前扩展聊天走 WS `chat.send`**，见上文。

---

### 2. WebSocket 接口（实时补全）

- **当前 Gateway**：补全若启用，应与 **同一 WS** 上的 Gateway 协议一致；插件中 [`autocompleteProvider`](src/providers/autocompleteProvider.ts) 仍发送 **非标准** JSON（`type: "autocomplete"`），**需与真实 Gateway 能力核对**，可能与官方方法列表不一致。
- **历史草稿中的地址** `ws://{host}:{port}/openclaw/ws` **不适用于** 官方 Gateway 根路径 WS。

#### 2.1 插件 → OpenClaw（补全请求）

插件发送 JSON 文本消息，例如：

```json
{
  "type": "autocomplete",
  "requestId": "唯一请求 ID（字符串）",
  "currentCode": "光标前的完整代码内容",
  "cursorPosition": 123,
  "fileType": "typescript",
  "timeout": 500
}
```

- `cursorPosition`：光标在 `currentCode` 中的字符索引（从 0 开始）。
- `timeout`：插件侧等待响应的超时时间（毫秒），超时后不再使用该次响应。

#### 2.2 OpenClaw → 插件（补全响应）

OpenClaw 返回 JSON 文本消息，需包含与请求一致的 `requestId`，以便插件匹配：

**成功示例：**

```json
{
  "requestId": "与请求中的 requestId 一致",
  "completionText": "建议补全的代码片段",
  "confidence": 0.85,
  "isTruncated": false
}
```

**错误示例：**

```json
{
  "requestId": "与请求中的 requestId 一致",
  "error": "错误描述"
}
```

- `confidence`：置信度 0–1，插件仅当 `confidence > 0.5` 时展示补全。
- `isTruncated`：补全是否被截断。

若 OpenClaw 不支持实时补全或连接失败，插件会关闭该功能并提示用户。

---

### 3. 超时与错误

- **Gateway 聊天（`chat.send`）**：默认 **600 秒**（`openclaw.chatResponseTimeoutSeconds`）内若**无任何进行中帧**则报超时；Gateway 在长任务期间应下发进行中 `chat`/`agent` 等事件以便扩展重置计时（详见 [`docs/gateway-api.md`](docs/gateway-api.md)）。
- **Gateway RPC**：单次 RPC 约 **60 秒** 超时。
- **补全请求**：插件侧 500ms 超时，超时后丢弃该次补全，不打断输入。
- **WebSocket 连接（Connect）**：侧栏「连接」默认约 **10 秒**内未收到 `hello-ok` 则失败；设置页「测试连接」（`ephemeral`）默认 **15 秒**（见 `openclawService.connect`）。

以上为插件侧行为说明；对接 **官方 Gateway** 时以 [Gateway Protocol](https://docs.openclaw.ai/gateway/protocol) 与仓库 `server-methods-list.ts` 为准。
