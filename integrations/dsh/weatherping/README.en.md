<div align="center">

<img src="icon.svg" width="52" height="52" alt="@local/weatherping" />

# @local/weatherping

**All-in-One WeatherPing Bundle for DeepSeek Harness (Recommended)**

[简体中文](README.md) · **English** · [Root README](../../../README.en.md) · [Dev Docs](../../../docs/DEVELOPMENT.en.md)

</div>

---

A pure YAML Cordis bundle (`cordis.patch.yml`) that wires the entire WeatherPing experience in one install:

| Row `id` | Backing Package | Role |
| :--- | :--- | :--- |
| `weatherping-daemon` | `@local/weatherping-mcp` | Probes/reuses or runs an in-process daemon (default `:8790`), providing `weatherpingRuntime` |
| `weatherping-mcp` | `@deepseek-ai/dsh-mcp-client` | Connects via Streamable HTTP to `rt.mcpUrl` and registers 10 MCP tools |
| `weatherping-notifier` | `@local/weatherping-notifier` | Consumes SSE alerts for native macOS/Windows desktop notifications |
| `weatherping-ui` | `@local/weatherping-ui` | Renders the animated weather orb, 0-model-token popover, and flat session drawer |
| `preset-weatherping` | `@deepseek-ai/dsh-agent-preset` | Registers an isolated `WeatherPing` Agent preset (allowlists the 10 weather tools) |

## Install

Build at the repo root first (`pnpm install && pnpm build`):

- **Desktop DSH**: **Plugins → Add plugin** with this directory's **absolute path**.
- **Web / Custom Profile**: `dsh plugin --profile web add /abs/path/to/weatherping/integrations/dsh/weatherping`

> **Do not mix with the 3 atomic bundles**: row IDs overlap with no mutual-exclusion guard; an atomic `notifier`/`ui` loaded afterward overwrites the row and drops its `!!js rt.*` bindings.

## Customization

This bundle has no top-level `config` object. Override specific rows by `id` in your profile's `cordis.patch.yml` (preserve `inject: [weatherpingRuntime]` and `rt.*` when overriding `notifier`/`ui`):

```yaml
- id: weatherping-daemon
  name: '@local/weatherping-mcp'
  config:
    port: 8791
    dataDir: /path/to/weatherping-data

- id: weatherping-notifier
  name: '@local/weatherping-notifier'
  inject: [weatherpingRuntime]
  config:
    endpoint: !!js '((rt) => rt.notificationsUrl)(ctx.get("weatherpingRuntime"))'
    headers: !!js '((rt) => rt.headers)(ctx.get("weatherpingRuntime"))'
    desktop: false
```

Component docs: [weatherping-mcp](../weatherping-mcp/README.en.md) · [weatherping-notifier](../weatherping-notifier/README.en.md) · [weatherping-ui](../weatherping-ui/README.en.md).
