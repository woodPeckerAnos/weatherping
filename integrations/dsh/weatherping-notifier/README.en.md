<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh-notifier" />

# @weatherping/dsh-notifier

**SSE Notification Relay & Native macOS / Windows Desktop Notifier**

[简体中文](README.md) · **English** · [Root README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.en.md) · [Dev Docs](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.en.md)

</div>

---

Zero-dependency host-only plugin consuming `GET /v1/notifications/stream` for native desktop alerts without webhooks, while providing the `weatherpingNotifier` mute service for `@weatherping/dsh-ui`.

- **Dedup & Catch-up**: SHA-256 keys over `[at, ruleId, level, title, body]` (200-item FIFO). Initial `ready` builds baseline silently; reconnect `ready` replays missed in-memory notifications.
- **Retries & Mute**: Up to 3 attempts (`1×` / `2× retryDelayMs` backoff). In-memory mute suppresses desktop popups only—not `sessionId` prompts.

## Install

- **From npm**: in Desktop use **Plugins → Add plugin** with `@weatherping/dsh-notifier`; for Web / custom profiles run `dsh plugin --profile web add @weatherping/dsh-notifier`.
- **From local source**: run `pnpm install && pnpm build`, then add this directory by absolute path.

Requires a running WeatherPing daemon (hosted via `@weatherping/dsh-mcp` or run standalone with `@weatherping/server`). Do not mix with the `@weatherping/dsh` aggregate bundle.

## Configuration (`id: weatherping-notifier`)

| Field | Default & Precedence | Notes |
| :--- | :--- | :--- |
| `endpoint` | `config.endpoint` ?? `WEATHERPING_EVENTS_URL` ?? derived from `WEATHERPING_MCP_URL` (default `:8790`) | SSE stream URL |
| `headers` | unset | Highest-priority headers (any object, including `{}`, bypasses `token`/`tokenEnv`) |
| `token` / `tokenEnv` | `env['WEATHERPING_MCP_TOKEN']` | Bearer token & env name (explicit `""` disables fallback) |
| `desktop` | `true` | Native popups on `darwin` / `win32` |
| `reconnectDelayMs` / `retryDelayMs` | `2000` / `5000` (clamped `250..60000`) | Reconnect & retry delays in ms (connect timeout fixed at `5000ms`) |
| `sessionId` | `config.sessionId` > `WEATHERPING_DSH_SESSION_ID` > `""` | Non-empty sends queued prompts via `sessionController.prompt` (**consumes model tokens**) |
