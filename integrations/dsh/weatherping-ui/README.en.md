<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh-ui" />

# @weatherping/dsh-ui

**Animated Weather Orb, Zero-Model-Token Glance Controls & Flat Session UI**

[简体中文](README.md) · **English** · [Root README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.en.md) · [Dev Docs](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.en.md)

</div>

---

Built as a **same-origin Host proxy (`/api/weatherping/*`, owner-only) + Web `shell.overlay`** so daemon tokens never reach the browser, paired with the isolated `preset-weatherping` Agent preset.

## Progressive Layers

1. **Persistent Orb (44×44px)**: Drag `>5px` to snap to either screen edge (persisted in `localStorage`). Displays 11 live states (30s hysteresis on non-urgent sky changes), slows to `--wp-speed: 1.85` at rest, and expands a 6-second alert pill (up to 18 chars) on notifications.
2. **Minimalist Glance Popover (304px, Quadrant-Aware)**: 4 clean blocks — ① live weather & 1h mute (synced with desktop notifier); ② up to 2 zero-model-token rule toggles, or a 2-step cold-start guide when unconfigured (0-model-token office presets + model prompt for location); ③ quick session input; ④ **icon style switcher (`orb` vs `glyph`)**.
3. **Flat Session Drawer & Dynamic Cards**: Bubble-free stream, zero-dependency streaming Markdown renderer, and 4-layer atmospheric task cards (drifting WebP plate + scrim + shared 30fps `IntersectionObserver`-paused Canvas particles + selectable/collapsible DOM) covering all 10 MCP tools and 29 localized fields.

| Orb Style (`orb` · Default) | Glyph Style (`glyph`) | Badges |
| :---: | :---: | :---: |
| <img src="assets/icons/clear-day.svg" width="34" alt="clear-day" /> <img src="assets/icons/rain-light.svg" width="34" alt="rain-light" /> <img src="assets/icons/thunderstorm.svg" width="34" alt="thunderstorm" /> <img src="assets/icons/windy.svg" width="34" alt="windy" /> | <img src="assets/icons-glyph/clear-day.svg" width="34" alt="clear-day glyph" /> <img src="assets/icons-glyph/rain-light.svg" width="34" alt="rain-light glyph" /> <img src="assets/icons-glyph/thunderstorm.svg" width="34" alt="thunderstorm glyph" /> <img src="assets/icons-glyph/windy.svg" width="34" alt="windy glyph" /> | <img src="assets/badges/source-hardware.svg" width="16" alt="hardware" /> <img src="assets/badges/source-cloud.svg" width="16" alt="cloud" /> <img src="assets/badges/alert-ring.svg" width="16" alt="alert" /> |

## Install

- **From npm**: in Desktop use **Plugins → Add plugin** with `@weatherping/dsh-ui`; for Web / custom profiles run `dsh plugin --profile web add @weatherping/dsh-ui`.
- **From local source**: run `pnpm install && pnpm build`, then add this directory by absolute path.

This bundle provides the weather orb UI and host proxy only; it talks to a daemon at `127.0.0.1:8790` (or `WEATHERPING_MCP_URL`), so pair it with `@weatherping/dsh-mcp` or an external daemon. Do not mix with the `@weatherping/dsh` aggregate bundle.

## Host Configuration (`id: weatherping-ui`)

| Field | Default & Precedence | Notes |
| :--- | :--- | :--- |
| `mcpUrl` | non-empty `config.mcpUrl` ?? `WEATHERPING_MCP_URL` ?? `'http://127.0.0.1:8790/mcp'` | Upstream MCP URL; derives `${baseUrl}/v1/notifications/stream` |
| `token` | `typeof === 'string'` ?? `WEATHERPING_MCP_TOKEN` ?? `''` | Bearer token when `headers` is absent (Host-only) |
| `headers` | unset | Highest-priority headers object (including `{}`) |

## Build & Test

Rebuild `client.js` after editing templates, CSS, locales, or `assets/`:

```bash
pnpm --filter @weatherping/dsh-ui build && pnpm test:ui
```
