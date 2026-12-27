<div align="center">

<img src="icon.svg" width="52" height="52" alt="@local/weatherping-mcp" />

# @local/weatherping-mcp

**WeatherPing Daemon Host & MCP Streamable HTTP Plugin**

[简体中文](README.md) · **English** · [Root README](../../../README.en.md) · [Dev Docs](../../../docs/DEVELOPMENT.en.md)

</div>

---

Registers two DSH loader rows: `weatherping-daemon` (probes/reuses or spawns an in-process daemon and provides `weatherpingRuntime`) and `weatherping-mcp` (`@deepseek-ai/dsh-mcp-client` connecting via Streamable HTTP to `rt.mcpUrl`, exposing 10 `mcp__weatherping__weatherping_*` tools).

- **Probe & Lifecycle**: Probes `/healthz` (`1000ms` timeout). Reuses an existing WeatherPing daemon (`owned: false`, never stopped on unload), spawns in-process for unreachable loopback targets (`owned: true`, graceful shutdown on unload), and fails fast for unreachable remote URLs.

## Install

Run `pnpm install && pnpm build` at the repo root first (symlinks to `packages/server/dist`), then add via Desktop GUI or `dsh plugin --profile web add <abs-path>` (do not mix with `@local/weatherping`).

## Configuration (`id: weatherping-daemon`)

| Field | Default & Precedence | Notes |
| :--- | :--- | :--- |
| `host` | `config.host` > `WEATHERPING_HOST` > YAML > `'127.0.0.1'` | Non-loopback requires token; setting `host`/`port` suppresses `WEATHERPING_MCP_URL` |
| `port` | `config.port` > `WEATHERPING_PORT` > YAML > `8790` | `0` binds an ephemeral port (skips probe) |
| `token` | non-empty `config.token` > `env[server.tokenEnv]` (default `WEATHERPING_MCP_TOKEN`) | Used for daemon auth and `rt.headers` |
| `dataDir` | `config.dataDir` > `WEATHERPING_DATA_DIR` > YAML > `~/.weatherping` | Snapshot & logs directory |
| `config` | unset | Optional YAML config path |
| `mcpUrl` | `config.mcpUrl` > `WEATHERPING_MCP_URL` > `http://<host>:<port>/mcp` | Full MCP target URL |

See [Developer Reference](../../../docs/DEVELOPMENT.en.md#3-mcp-tools--resources) for all 10 tools and 4 resources.
