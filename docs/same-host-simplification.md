# 插件与 OpenClaw 同机（简化假设）

**前提**：VS Code 与 Gateway 在同一台电脑、路径一致。

**扩展**：用 **`workspaceFolders[0]`** 作为 `Context workspace root` 与文件列表扫描根（不做多根推断、不记状态）。

**OpenClaw**：同机时模型可用官方 **`read` + 绝对路径** 读你的工程（见 [Agent workspace](https://docs.openclaw.ai/concepts/agent-workspace)；注意 sandbox 策略）。可选把 `agent.workspace` 指到工程根，相对路径也更自然。

详见 [`gateway-api.md`](./gateway-api.md) 与 README。
