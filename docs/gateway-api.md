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

| 步骤 | 方法 / 事件 | 说明 |
|------|-------------|------|
| 握手 | `connect`（`req`） | 含 device auth v2、token、scopes |
| 会话 | `sessions.create`（`req`） | `params: { label }`；成功则持久化返回的 **`key`** 作为 `sessionKey` |
| 会话（兼容） | — | 若错误含 **`unknown method`** 且与 `sessions.create` 相关，则生成本地 **`openclaw-vscode-<hex>`** 作为 `sessionKey` 并持久化（仍非 `main`） |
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
