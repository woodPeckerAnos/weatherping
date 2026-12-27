<div align="center">

<img src="docs/assets/weatherping-banner-en.gif" alt="WeatherPing — Set a weather rule in one sentence, catch every clear break" width="100%" />

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 22" />
  <a href="https://www.npmjs.com/package/@weatherping/dsh"><img src="https://img.shields.io/npm/v/@weatherping/dsh?style=flat-square&logo=npm&label=npm&color=CB3837" alt="npm @weatherping/dsh" /></a>
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP%20%2F%20stdio-0EA5E9?style=flat-square" alt="MCP" />
  <img src="https://img.shields.io/badge/License-MITNC-6366F1?style=flat-square" alt="MITNC License" />
</p>

</div>

Drizzling all workday and hoping for a few minutes' break in the rain to grab a coffee ☕️?  
Stormy weekend and waiting to catch the exact pause in the rain to rush your dog 🐺 out for a quick bathroom break?  

> Morning forecast: *"Rain stops for an hour at 1 PM in Shanghai."*  
> *"I'm in Pudong—where exactly did the rain stop?!"*  
> *"Weather forecast ☁️, get your timing right!"*

---

**WeatherPing** is a **proactive weather alert service**.  
It pulls from cloud weather APIs and also supports connecting your own local weather sensors.

Set up a rule in a single sentence:

*"Create a weather watch for Zhangjiang, Pudong, Shanghai: if it's a rainy day, send me an alert when the rain stops."*

<img src="docs/assets/hero-en-light.png" width="100%" alt="Alert that the rain has stopped and it is time to walk the dog" />

<p align="center">
  <strong><a href="#use-in-an-agent">Usage</a></strong> · <strong><a href="#plugin-support">Plugin Support</a></strong> · <strong><a href="#development">Development</a></strong> · <strong><a href="#license">License</a></strong>
</p>

---

### Use in an Agent

Supported on **DeepSeek Harness (DSH)** and published on npm. Install the all-in-one bundle [`@weatherping/dsh`](https://www.npmjs.com/package/@weatherping/dsh) (it pulls in `@weatherping/server` automatically)—no repository clone or local build required—for the animated weather orb, desktop popups, and an isolated weather session all at once:

1. **Install from npm (recommended)**:
   - **Desktop DSH (in-app)**: Open **Plugins → Add plugin**, enter the npm package name `@weatherping/dsh`, and confirm the install; or simply ask the Agent to install npm plugin `@weatherping/dsh` (which uses `plugin_manager` `install_bundle`).
     > Desktop's `desktop` profile is exclusively managed by Electron—external `dsh plugin --profile desktop ...` commands are refused. Use the in-app Plugins page or the Agent instead.
   - **Web / Custom Profile (CLI)**: With `dsh` and `pnpm` on `PATH` (`--profile` goes before `add`):

```bash
dsh plugin --profile web add @weatherping/dsh
```

   Or install the three modular atomic plugins instead of the all-in-one bundle:

```bash
dsh plugin --profile web add @weatherping/dsh-mcp @weatherping/dsh-notifier @weatherping/dsh-ui
```

   > **Choose one, never mix both**: row IDs overlap with no mutual-exclusion guard. Default installs use npm `latest`; append `@<version>` to pin a specific version.

2. **Or install from local source (for development)**:

   Build at the repository root, then install by absolute directory path:

```bash
pnpm install && pnpm build
```

   - **Desktop DSH**: Open **Plugins → Add plugin** and select the **absolute path** to `.../integrations/dsh/weatherping`.
   - **Web / Custom Profile**:

```bash
# All-in-one bundle
dsh plugin --profile web add /abs/path/to/weatherping/integrations/dsh/weatherping
```

3. **Start using it**:
   - Click the floating **animated weather orb** to use "Enable office presets in one click" and quickly turn on "Sudden Rain Window Closing" (`突雨关窗`) and "High Wind Alert" (`大风提醒`) (**0 model tokens**).
   - Or open the weather session and give instructions in natural language, for example: *"Set my location to Jinqiao, Pudong, Shanghai, and remind me 10 minutes before it rains between 17:30 and 19:00 on weekdays."*
   - To adjust the default port (`8790`), data directory, or turn off desktop popups, refer to [`integrations/dsh/weatherping/README.en.md`](integrations/dsh/weatherping/README.en.md) and override them in your profile's `cordis.patch.yml`.

### Use as a Service

WeatherPing runs on a deterministic rule engine at its core (**0 model tokens** for background monitoring) and can be started standalone with any client that supports MCP or HTTP/SSE:

Published on npm as [`@weatherping/server`](https://www.npmjs.com/package/@weatherping/server) (self-contained engine and adapters bundled in, providing the `weatherping` command):

- **Option A: run without installing (`npx`, use `--package` because the binary name differs from the package name)**:

```bash
npx --package @weatherping/server weatherping serve
```

- **Option B: install globally from npm**:

```bash
npm install -g @weatherping/server
weatherping serve
```

- **Option C: run from the repository source**:

```bash
pnpm install && pnpm build
pnpm weatherping serve
```

The service listens on `http://127.0.0.1:8790` by default (data directory `~/.weatherping`):

- **Health check**: `curl http://127.0.0.1:8790/healthz` (returns `{ ok: true, ... }`).
- **Streamable HTTP MCP hosts**: connect directly to `http://127.0.0.1:8790/mcp`
- **stdio MCP hosts**: `weatherping stdio-proxy` after global install (or `npx --package @weatherping/server weatherping stdio-proxy`):

```bash
weatherping stdio-proxy --url http://127.0.0.1:8790/mcp
```

Common CLI subcommands (only space-separated `--flag value` after the subcommand):

```bash
weatherping serve [--config <path>] [--data-dir <path>] [--host <host>] [--port <port>]
weatherping evaluate                       # trial-run once in the current process without notifying
weatherping tick                           # evaluate immediately and dispatch notifications + persist snapshot
```

> `evaluate` / `tick` read and write the local snapshot files under `--data-dir`; they do **not** make an RPC call to a running daemon.

- **Connect local climate sensors (optional)**: set `WEATHERPING_HOME_RAIN_TOKEN` and POST single-field JSON frames from your hardware to trigger real-time evaluation:

```bash
curl -X POST http://127.0.0.1:8790/v1/ingest/home-rain \
  -H "Authorization: Bearer $WEATHERPING_HOME_RAIN_TOKEN" \
  -H "content-type: application/json" \
  -d '{"is_precipitating":1,"wind_speed":2.6}'
```

---

## Plugin Support

WeatherPing's core service is completely decoupled from any specific Agent runtime—any host supporting MCP or HTTP/SSE can connect directly.

Currently supported on **DeepSeek Harness (DSH)** (`^0.3.0-rc.4 || ^0.4.0-0`; choose **either** the all-in-one bundle **or** the atomic plugins—do not mix them):

| Icon | Package | Role | Docs |
| :---: | :--- | :--- | :--- |
| <img src="integrations/dsh/weatherping/icon.svg" width="28" height="28" alt="weatherping" /> | [`@weatherping/dsh`](https://www.npmjs.com/package/@weatherping/dsh) *(Recommended)* | All-in-one bundle (daemon + MCP + notifier + UI + isolated preset) | [中文](integrations/dsh/weatherping/README.md) · [EN](integrations/dsh/weatherping/README.en.md) |
| <img src="integrations/dsh/weatherping-mcp/icon.svg" width="28" height="28" alt="weatherping-mcp" /> | [`@weatherping/dsh-mcp`](https://www.npmjs.com/package/@weatherping/dsh-mcp) | Daemon lifecycle management & 10 MCP tools | [中文](integrations/dsh/weatherping-mcp/README.md) · [EN](integrations/dsh/weatherping-mcp/README.en.md) |
| <img src="integrations/dsh/weatherping-notifier/icon.svg" width="28" height="28" alt="weatherping-notifier" /> | [`@weatherping/dsh-notifier`](https://www.npmjs.com/package/@weatherping/dsh-notifier) | SSE event stream relay & native macOS/Windows desktop notifications | [中文](integrations/dsh/weatherping-notifier/README.md) · [EN](integrations/dsh/weatherping-notifier/README.en.md) |
| <img src="integrations/dsh/weatherping-ui/icon.svg" width="28" height="28" alt="weatherping-ui" /> | [`@weatherping/dsh-ui`](https://www.npmjs.com/package/@weatherping/dsh-ui) | Animated weather orb, 0-model-token glance popover & flat session cards | [中文](integrations/dsh/weatherping-ui/README.md) · [EN](integrations/dsh/weatherping-ui/README.en.md) |

Standalone server package (not a DSH bundle; for CLI / standalone daemon / pulled in by `dsh-mcp`): [`@weatherping/server`](https://www.npmjs.com/package/@weatherping/server).

---

## Development

Requires **Node.js >= 22** and **pnpm 12.18.0**:

```bash
# 1. Install dependencies and build frontend client.js and backend dist
pnpm install && pnpm build

# 2. Start the local service (default 127.0.0.1:8790)
pnpm weatherping serve

# 3. Check service health
curl http://127.0.0.1:8790/healthz
```

If you modify frontend templates or styles under `integrations/dsh/weatherping-ui`, run `pnpm --filter @weatherping/dsh-ui build` to regenerate `client.js`.

### File Architecture

```text
weatherping/
├── packages/
│   ├── core/          # L0: Pure rule engine, timelines, 28 weather variables & port contracts (zero runtime deps)
│   ├── adapters/      # L1: open-meteo / caiyun / local hardware ingest / webhook / file storage
│   ├── app/           # L2: Business service, scheduler, runtime snapshot & UI state mapping (only wiring imports adapters)
│   └── server/        # L3: HTTP / SSE / Stateless MCP / stdio-proxy / CLI entry point
├── integrations/dsh/  # DeepSeek Harness plugin family (all-in-one + mcp / notifier / ui atomic bundles)
└── docs/              # Developer reference docs & visual assets
```

For full environment variables, HTTP/SSE APIs, the MCP tool list, and test and verification commands, see the **[Developer Reference](docs/DEVELOPMENT.en.md)** ([简体中文](docs/DEVELOPMENT.md)).
For the npm release workflow, see the **[Release Guide](docs/RELEASING.md)** (Chinese).

---

## License

This project is open-sourced under the **[MITNC](https://github.com/the-shop/mitnc)** license (MIT License, excluding Anthropic and its affiliates). See [LICENSE](LICENSE) for the full terms.
