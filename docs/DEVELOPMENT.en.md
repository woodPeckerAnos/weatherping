# WeatherPing Developer Reference

[简体中文](DEVELOPMENT.md) · **English** · [Back to Root README](../README.en.md)

Complete technical reference covering environment variables, YAML & CLI specifications, HTTP/SSE endpoints, MCP tools & resources, architecture rules, and verification commands.

---

## 1. Environment Variables & Configuration

`env-names.json` declares **15** contracted `WEATHERPING_*` variables (enforced by `scripts/check-env-names.mjs`). Additional dynamic variable names are supported via `tokenEnv` in YAML or plugin configs.

### 1.1 Environment Variables

| Variable | Default | Scope | Notes & Edge Cases |
| :--- | :--- | :--- | :--- |
| `WEATHERPING_HOST` | `'127.0.0.1'` | server / mcp | Bind host; non-loopback hosts (`!== 127.0.0.1/localhost/::1`) require a token |
| `WEATHERPING_PORT` | `8790` | server / mcp | Integer `0..65535` (`0` = ephemeral port, skips probe); empty string converts to `0` |
| `WEATHERPING_DATA_DIR` | `~/.weatherping` | server / mcp | Directory for `snapshot.json` and daily logs |
| `WEATHERPING_MCP_TOKEN` | unset | server / all plugins | Default Bearer token for `/mcp`, `/v1/state`, `/v1/notifications/stream` (renamable via YAML `server.tokenEnv`) |
| `WEATHERPING_MCP_URL` | `http://127.0.0.1:8790/mcp` | `stdio-proxy` / mcp / notifier / ui | Upstream MCP target URL (**ignored by `serve` binding**; suppressed when `host`/`port` are explicitly passed to `weatherping-mcp`) |
| `WEATHERPING_EVENTS_URL` | derived from `MCP_URL` | notifier | Explicit SSE stream URL override |
| `WEATHERPING_DSH_SESSION_ID` | `""` | notifier | Non-empty enables queued DSH session prompts (`sessionController.prompt`, **consumes model tokens**) |
| `WEATHERPING_CAIYUN_TOKEN` | unset | server | Auto-wires Caiyun source (current + forecast + alerts, default 400 calls/day, 15m stale window) |
| `WEATHERPING_HOME_RAIN_TOKEN` | unset | server | Auto-wires `home-rain` `http-ingest` source and secures `/v1/ingest/home-rain` |
| `WEATHERPING_WEBHOOK_URL` | unset | server | Auto-wires default webhook when YAML `notify.webhooks` is omitted |
| `WEATHERPING_WEBHOOK_TOKEN` | unset | server | Attaches Bearer header to default webhook when non-empty |
| `WEATHERPING_LATITUDE` / `WEATHERPING_LONGITUDE` / `WEATHERPING_TIME_ZONE` | unset | server | Must all be set together; overrides YAML `location` and initializes an empty snapshot only |
| `WEATHERPING_LOCATION_NAME` | unset | server | Applied only when the lat/lon/tz trio is present |

### 1.2 Optional YAML (`config.example.yaml`)

- Supported top-level keys: `location`, `storage.dataDir`, `scheduler` (`pollSeconds: 180`, `idlePollSeconds: 300`), `sources`, `notify.webhooks`, `server` (`host`, `port`, `tokenEnv`, `ingestRatePerMinute: 60`).
- Precedence: **built-in defaults → YAML → env vars → CLI/explicit overrides**.
- Constraints:
  - Any `rules` key in YAML throws immediately (rules are MCP-only and persisted in `${dataDir}/snapshot.json`).
  - Plaintext `server.token` in YAML is ignored; use `tokenEnv`.
  - `notify.webhooks` **appends alongside** `ConsoleMemoryNotifier` (never replaces it). Webhooks default to `5000ms` timeout and 1 retry (2 attempts total) without blocking rule state commits.
  - `sources` shallow-merge by `id`. Using `config.example.yaml` to override `home-rain` requires a non-empty `WEATHERPING_HOME_RAIN_TOKEN`.

### 1.3 CLI Subcommands & Parser Rules

Entry point: `packages/server/dist/cli.js` (or `pnpm weatherping`). Hand-written parser accepts **space-separated `--flag value` pairs placed after the subcommand only**—no `--flag=value`, no short flags (`-h`/`-p`), no `--help`/`--version` (exits 1 with usage), and no `--token`.

| Subcommand | Active Flags | Behavior |
| :--- | :--- | :--- |
| `serve` | `--config` `--data-dir` `--host` `--port` | Starts HTTP daemon (no probe/reuse; exits 1 on port conflict); graceful shutdown on `SIGINT`/`SIGTERM` (ignores `--url`) |
| `evaluate` | `--config` `--data-dir` `--host` `--port` | Evaluates enabled rules **in-process** against `dataDir` snapshot; prints `DryRunResult[]` JSON without notifying or committing state |
| `tick` | same | Runs one **in-process** `service.tick()`, dispatches notifications, writes snapshot, and prints `TickReport` JSON (not an RPC to a running daemon) |
| `stdio-proxy` | `--url` (plus config flags) | Never spawns a daemon; forwards `tools/list`, `tools/call`, `resources/list`, and `resources/read` over stdin/stdout to upstream `/mcp` |

---

## 2. HTTP API & SSE Protocol

### 2.1 Daemon HTTP Routes (Default `127.0.0.1:8790`)

Plain HTTP only, no CORS headers, no static asset serving, `1 MiB` JSON body limit, exact case-sensitive paths. While shutting down, `GET /healthz` returns `503 (ok: false)` and all other routes return `503` before auth.

| Method & Path | Auth & Check Order | Response & Errors |
| :--- | :--- | :--- |
| `GET /healthz` | Always public | `200` `{ ok, uptimeSeconds, ...service.status() }`; non-GET `404` |
| `GET /v1/state` | Global Bearer (if set) → Method | `200` `WeatherUiSnapshot` (no coordinates/clauses/logs); `401` / `405` |
| `GET /v1/notifications/stream` | Method → Global Bearer | `200` SSE stream; non-GET `405` first, invalid token `401` |
| `POST /v1/ingest/:sourceId` | Registered `http-ingest` source → source's `env[tokenEnv]` Bearer → per-source rate limit (60/min) | `200` `{ ok:true, wetTransition, payload }`; wakes scheduler on wet/dry transition; `404`/`401`/`429`/`400` |
| `POST /mcp` | Global Bearer → Method | Stateless MCP Streamable HTTP (new server/transport per POST); non-POST `405` JSON-RPC error |

### 2.2 SSE `/v1/notifications/stream` Events

Writes `retry: 2000` on connect and `: keep-alive` comments every `20s` (no `id:` / `Last-Event-ID`). Exactly 3 named events:

| `event` | When Sent | Payload |
| :--- | :--- | :--- |
| `ready` | Once immediately on connect | `{ recentNotifications }`: up to 50 newest-first in-memory records (volatile across restarts) |
| `weather_snapshot` | Immediately after `ready`, then on UI state changes | `WeatherUiSnapshot` (deduplicated by `JSON.stringify`) |
| `notification` | Live when required notifiers record a dispatch | `{ level: "forecast"\|"met"\|"service", title, body, ruleId, meta, at }` |

### 2.3 DSH Host Proxy Routes (`@weatherping/dsh-ui`, under DSH `/api`, Owner-Only)

- `GET /api/weatherping/stream`: proxies daemon SSE stream
- `POST /api/weatherping/rule/toggle`: validates `{ id, enabled }` and invokes MCP `weatherping_rule_toggle`
- `POST /api/weatherping/preset`: creates `突雨关窗` and `大风提醒` via two `weatherping_rule_upsert` calls
- `GET` / `POST /api/weatherping/mute`: reads/updates `weatherpingNotifier` in-memory mute (default 60m, range `(0, 1440]`)

---

## 3. MCP Tools & Resources

Server identity: `{ name: "weatherping", version: "1.0.0" }`. No MCP prompts, resource templates, or subscriptions.

### 3.1 10 MCP Tools (Exposed in DSH as `mcp__weatherping__<raw_name>`)

| Raw Tool Name | Key Arguments | Result & Side Effects |
| :--- | :--- | :--- |
| `weatherping_status` | `{}` | Location, source health/quota, rule phase summary & latest **10** notifications (read-only) |
| `weatherping_rules_list` | `{}` | Full `Rule[]` array (read-only) |
| `weatherping_set_location` | `latitude`, `longitude`, `timeZone`, `name?` | Validates IANA TZ, persists, asynchronously calls `wake()` |
| `weatherping_rule_upsert` | `name`, `clauses` (≥1), optional fields | Applies safe defaults & slug+hash `id`, saves + `wake()`, returns `warnings`, `trial` or `nextStep` |
| `weatherping_rule_patch` | `id`, `patch` | Deep object merge (arrays replace; blocks prototype pollution), saves + `wake()`, includes `trial` when enabled |
| `weatherping_rule_toggle` | `id`, `enabled` | Toggles rule + `wake()`; resets `done`/`expired` to `idle` on re-enable |
| `weatherping_rule_delete` | `ruleId` *(not `id`)* | Deletes rule & state; missing rule returns `{ deleted: false }` without `isError` |
| `weatherping_evaluate` | `ruleId?` | Raw `DryRunResult[]` array without notifying or committing state |
| `weatherping_tick` | `{}` | Raw `TickReport`; dispatches notifications and writes snapshot |
| `weatherping_test_notify` | `ruleId?` | Dispatches a `service` test notification, returns `{ ok: true }` |

### 3.2 4 Read-Only Resources

| URI | MIME | Description |
| :--- | :--- | :--- |
| `weatherping://config` | `application/json` | Redacted runtime config (keys matching token/secret/password/authorization/api_key replaced with `"***"`) |
| `weatherping://rules` | `application/json` | All rules in memory |
| `weatherping://state` | `application/json` | Full `RuntimeSnapshot` (distinct from `/v1/state` minimal UI snapshot) |
| `weatherping://log/today` | `text/plain` | Today's log file contents (local day in configured timezone) |

> **DSH Preset Boundary**: `preset-weatherping` allowlists only the 10 `mcp__weatherping__weatherping_*` tools (excluding shared `dsh-mcp-resources` tools such as `read_mcp_resource`). Use a standard session with `dsh-mcp-resources` enabled to read resource URIs directly.

---

## 4. Architecture & Verification Commands

```text
@weatherping/core      (L0: 28 variables, timeline, pure rule engine & ports — no node:*, process.env, Date.now, Math.random)
        ↑
@weatherping/adapters  (L1: open-meteo / caiyun / http-pull / http-ingest / webhook / memory-notifier / file-store)
        ↑
@weatherping/app       (L2: service / scheduler / runtime-store / ui-state; only src/wiring imports adapters)
        ↑
@weatherping/server    (L3: HTTP / SSE / Stateless MCP / stdio-proxy / CLI / ensureWeatherPingServer)
```

Verification commands (Node.js `>= 22`, `pnpm@12.18.0`):

```bash
pnpm install        # Install deps & workspace root symlinks (@weatherping/server resolves via exports to packages/server/dist)
pnpm build          # Rebuild weatherping-ui/client.js + tsc -b packages/*/dist
pnpm typecheck      # Project references + e2e typecheck
pnpm depcheck       # dependency-cruiser + core purity + env-names.json contract
pnpm test           # Workspace unit tests
pnpm test:dsh       # mcp + notifier tests
pnpm test:ui        # UI tests + syntax check on client.js / index.js
pnpm test:e2e       # Full build + real daemon & MCP client E2E tests
pnpm check          # Full CI gate
```

## 5. Release Boundary & npm Publishing

Five public packages are published under the `@weatherping` scope:

- `@weatherping/server`: the only package published from `packages/`. Its `prepack` runs `packages/server/scripts/build-release.mjs`, which uses `tsdown` to inline the private `core` / `adapters` / `app` packages into `release-dist/`, leaving only `yaml`, `zod`, and `@modelcontextprotocol/sdk` as external npm dependencies. Local development still uses the `tsc -b` output in `dist/` (`publishConfig.linkDirectory: false` keeps workspace symlinks pointing at package roots).
- `@weatherping/dsh`, `@weatherping/dsh-mcp`, `@weatherping/dsh-notifier`, `@weatherping/dsh-ui`: the four DSH plugin bundles, published without `private`. `workspace:*` ranges are rewritten to exact versions during pack/publish.

`@weatherping/core`, `@weatherping/adapters`, and `@weatherping/app` are `private: true` and are never published by pnpm.

See [RELEASING.md](RELEASING.md) (Chinese) for the full procedure.
