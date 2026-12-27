<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh-ui" />

# @weatherping/dsh-ui

**动态天气球、零模型 Token 态势浮层与扁平天气会话 UI**

**简体中文** · [English](README.en.md) · [根 README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.md) · [开发文档](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.md)

</div>

---

采用 **Host 同源代理（`/api/weatherping/*`，Owner-only）+ Web `shell.overlay`** 架构，浏览器不接触 daemon Token，并附带隔离的 `preset-weatherping` Agent Preset。

## 三层交互

1. **常驻天气球（44×44px）**：左键拖动 `>5px` 自由吸附左右边缘并持久化；覆盖 11 种天气/运行态（非紧急天空切变 30s 防抖），常态 `--wp-speed: 1.85` 静默节拍，预警时展开 6 秒单行胶囊（最长 18 字）。
2. **极简态势浮层（304px，象限自适应）**：4 块轻量内容——① 实况与「静音 1h」（联动桌面通知）；② 最多 2 条 0 模型 Token 规则开关，未配置时切为 2 步冷启动（0 模型 Token 一键办公预设 + 发 prompt 设置地点）；③ 快速会话入口；④ **图标样式切换（球体 `orb` / 去底盘 `glyph`）**。
3. **扁平天气会话与动态卡片**：无气泡无 Tab、自研流式 Markdown 渲染、四层动态大气任务卡（WebP 慢漂移 + 遮罩 + 共享 30fps Canvas 离屏停绘粒子层 + 可折叠 DOM），完整投影 10 个 MCP 工具与 29 项本地化字段。

| 球体风格 (`orb` · 默认) | 去底盘风格 (`glyph`) | 微角标 |
| :---: | :---: | :---: |
| <img src="assets/icons/clear-day.svg" width="34" alt="clear-day" /> <img src="assets/icons/rain-light.svg" width="34" alt="rain-light" /> <img src="assets/icons/thunderstorm.svg" width="34" alt="thunderstorm" /> <img src="assets/icons/windy.svg" width="34" alt="windy" /> | <img src="assets/icons-glyph/clear-day.svg" width="34" alt="clear-day glyph" /> <img src="assets/icons-glyph/rain-light.svg" width="34" alt="rain-light glyph" /> <img src="assets/icons-glyph/thunderstorm.svg" width="34" alt="thunderstorm glyph" /> <img src="assets/icons-glyph/windy.svg" width="34" alt="windy glyph" /> | <img src="assets/badges/source-hardware.svg" width="16" alt="hardware" /> <img src="assets/badges/source-cloud.svg" width="16" alt="cloud" /> <img src="assets/badges/alert-ring.svg" width="16" alt="alert" /> |

## 安装

- **从 npm 安装**：Desktop 在 **Plugins → Add plugin** 填 `@weatherping/dsh-ui`；Web / 自建 Profile 执行 `dsh plugin --profile web add @weatherping/dsh-ui`。
- **从本地源码安装**：`pnpm install && pnpm build` 后按本目录绝对路径添加。

本包只提供天气球 UI 与代理桥接，默认连接 `127.0.0.1:8790`（或 `WEATHERPING_MCP_URL`）的 daemon，需配合 `@weatherping/dsh-mcp` 或外部 daemon 使用；不要与聚合包 `@weatherping/dsh` 混装。

## Host 配置项（`id: weatherping-ui`）

| 字段 | 默认值与优先级 | 说明 |
| :--- | :--- | :--- |
| `mcpUrl` | 非空 `config.mcpUrl` ?? `WEATHERPING_MCP_URL` ?? `'http://127.0.0.1:8790/mcp'` | 上游 MCP 地址，自动推导 `${baseUrl}/v1/notifications/stream` |
| `token` | `typeof === 'string'` ?? `WEATHERPING_MCP_TOKEN` ?? `''` | 无 `headers` 时拼接 Bearer（仅 Host 使用） |
| `headers` | 未设置 | 最高优先级请求头对象（含 `{}`） |

## 构建与测试

修改模板、样式、locale 或 `assets/` 后需重建 `client.js`：

```bash
pnpm --filter @weatherping/dsh-ui build && pnpm test:ui
```
