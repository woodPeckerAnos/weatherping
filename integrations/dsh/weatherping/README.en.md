<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh" />

# @weatherping/dsh

**All-in-One WeatherPing Bundle for DeepSeek Harness (Recommended)**

[简体中文](README.md) · **English** · [Root README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.en.md) · [Dev Docs](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.en.md)

</div>

---

A pure YAML Cordis bundle (`cordis.patch.yml`) that wires the entire WeatherPing experience in one install:

| Row `id` | Backing Package | Role |
| :--- | :--- | :--- |
| `weatherping-daemon` | `@weatherping/dsh-mcp` | Probes/reuses or runs an in-process daemon (default `:8790`), providing `weatherpingRuntime` |
| `weatherping-mcp` | `@deepseek-ai/dsh-mcp-client` | Connects via Streamable HTTP to `rt.mcpUrl` and registers 10 MCP tools |
| `weatherping-notifier` | `@weatherping/dsh-notifier` | Consumes SSE alerts for native macOS/Windows desktop notifications |
| `weatherping-ui` | `@weatherping/dsh-ui` | Renders the animated weather orb, 0-model-token popover, and flat session drawer |
| `preset-weatherping` | `@deepseek-ai/dsh-agent-preset` | Registers an isolated `WeatherPing` Agent preset (allowlists the 10 weather tools) |

## Install

**Install from npm (recommended)**:

- **Desktop DSH**: **Plugins → Add plugin** with package name `@weatherping/dsh` (or Agent `install_bundle` with target `@weatherping/dsh`).
- **Web / Custom Profile**: `dsh plugin --profile web add @weatherping/dsh`

**Install from local source (development)**: run `pnpm install && pnpm build` at the repo root first:

- **Desktop DSH**: **Plugins → Add plugin** with this directory's **absolute path**.
- **Web / Custom Profile**: `dsh plugin --profile web add /abs/path/to/weatherping/integrations/dsh/weatherping`

> **Do not mix with the 3 atomic bundles**: row IDs overlap with no mutual-exclusion guard; an atomic `notifier`/`ui` loaded afterward overwrites the row and drops its `!!js rt.*` bindings.

## Customization

This bundle has no top-level `config` object. Override specific rows by `id` in your profile's `cordis.patch.yml` (preserve `inject: [weatherpingRuntime]` and `rt.*` when overriding `notifier`/`ui`):

```yaml
- id: weatherping-daemon
  name: '@weatherping/dsh-mcp'
  config:
    port: 8791
    dataDir: /path/to/weatherping-data

- id: weatherping-notifier
  name: '@weatherping/dsh-notifier'
  inject: [weatherpingRuntime]
  config:
    endpoint: !!js '((rt) => rt.notificationsUrl)(ctx.get("weatherpingRuntime"))'
    headers: !!js '((rt) => rt.headers)(ctx.get("weatherpingRuntime"))'
    desktop: false
```

Component docs: [weatherping-mcp](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-mcp/README.en.md) · [weatherping-notifier](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-notifier/README.en.md) · [weatherping-ui](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-ui/README.en.md).
