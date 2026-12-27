<div align="center">

<img src="icon.svg" width="52" height="52" alt="@local/weatherping-notifier" />

# @local/weatherping-notifier

**SSE 主动通知中继与 macOS / Windows 原生桌面弹窗插件**

**简体中文** · [English](README.en.md) · [根 README](../../../README.md) · [开发文档](../../../docs/DEVELOPMENT.md)

</div>

---

零第三方依赖的 Host-only 插件，持久消费 daemon 的 `GET /v1/notifications/stream`，无需 Webhook 即可弹出原生桌面通知，并提供 `weatherpingNotifier` 服务与 UI 联动静音。

- **去重与补收**：按 `[at, ruleId, level, title, body]` 做 SHA-256 去重（保留 200 条）；首次 `ready` 仅建基线不弹历史，重连 `ready` 自动补投断线期间未读记录。
- **重试与静音**：每条最多尝试 3 次（退避 `1×` / `2× retryDelayMs`）；内存静音仅抑制桌面弹窗，不抑制 `sessionId` 会话通道。

## 配置项（`id: weatherping-notifier`）

| 字段 | 默认值与优先级 | 说明 |
| :--- | :--- | :--- |
| `endpoint` | `config.endpoint` ?? `WEATHERPING_EVENTS_URL` ?? 由 `WEATHERPING_MCP_URL`（默认 `:8790`）推导 | SSE 事件流地址 |
| `headers` | 未设置 | 最高优先级请求头（提供对象含 `{}` 即忽略 `token`/`tokenEnv`） |
| `token` / `tokenEnv` | `env['WEATHERPING_MCP_TOKEN']` | Bearer Token 与环境变量名（显式 `""` 禁用回退） |
| `desktop` | `true` | `darwin`/`win32` 弹出桌面通知 |
| `reconnectDelayMs` / `retryDelayMs` | `2000` / `5000`（范围 `250..60000`） | 重连与重试基础间隔 ms（建连超时固定 `5000ms`） |
| `sessionId` | `config.sessionId` > `WEATHERPING_DSH_SESSION_ID` > `""` | 非空时通过 `sessionController.prompt` 队列推送（**会消耗模型 Token**） |
