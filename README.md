<div align="center">

<img src="docs/assets/weatherping-banner.gif" alt="WeatherPing — 一句话订好天气规则，精准卡点，雨歇不扫兴" width="100%" />

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 22" />
  <a href="https://www.npmjs.com/package/@weatherping/dsh"><img src="https://img.shields.io/npm/v/@weatherping/dsh?style=flat-square&logo=npm&label=npm&color=CB3837" alt="npm @weatherping/dsh" /></a>
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP%20%2F%20stdio-0EA5E9?style=flat-square" alt="MCP" />
  <img src="https://img.shields.io/badge/License-MITNC-6366F1?style=flat-square" alt="MITNC License" />
</p>

</div>

工作日连绵阴雨，想趁雨停的几分钟出去买杯咖啡 ☕️ ？  
暴雨的周末，想抓住雨停的瞬间带狗狗 🐺 抓紧上个厕所 ？  

> 上午看天气预报，上海下午 1 点雨停一个小时  
> “我在浦东，雨停在哪里？！”  
> “天气预报 ☁️ 你给我报好了喂！”

---

**WeatherPing** 是一个**天气主动播报服务**。  
不仅仅是从云端天气 API 获取信息，本地自搭建气候传感器也支持接入。

只需要一句话设置好规则：

*“帮我给上海市浦东新区张江创建一个天气预报巡查，如果当天是雨天，雨停的时候给我发个提醒”*

<img src="docs/assets/hero-zh-light.png" width="100%" alt="提示雨停该遛狗啦" />

<p align="center">
  <strong><a href="#在-agent-中使用">使用</a></strong> · <strong><a href="#插件支持">插件支持</a></strong> · <strong><a href="#开发">开发</a></strong> · <strong><a href="#协议">协议</a></strong>
</p>

---

### 在 Agent 中使用

已支持 **DeepSeek Harness (DSH)**，插件已上架 npm。推荐直接安装一体化聚合包 [`@weatherping/dsh`](https://www.npmjs.com/package/@weatherping/dsh)（会自动安装依赖的 `@weatherping/server`），无需 clone 仓库、无需本地构建，即可同时获得动态天气球、桌面弹窗与独立天气会话：

1. **从 npm 安装（推荐）**：
   - **Desktop DSH（应用内安装）**：打开 **Plugins → Add plugin**，输入 npm 包名 `@weatherping/dsh` 并按确认框安装；或直接对 Agent 说“帮我安装 npm 插件 `@weatherping/dsh`”（底层走 `plugin_manager` 的 `install_bundle`）。
     > Desktop 的 `desktop` profile 由 Electron 独占管理，外部 `dsh plugin --profile desktop ...` 会被拒绝，请直接用应用内界面或 Agent 安装。
   - **Web / 自建 Profile（CLI）**：在 `dsh` 与 `pnpm` 均位于 `PATH` 的环境中执行（`--profile` 写在 `add` 之前）：

```bash
dsh plugin --profile web add @weatherping/dsh
```

   如不想装聚合包、按需组合三个原子插件，执行：

```bash
dsh plugin --profile web add @weatherping/dsh-mcp @weatherping/dsh-notifier @weatherping/dsh-ui
```

   > **二选一，请勿混装**：聚合包与三个原子包的行 `id` 重叠且无互斥守卫。默认安装 npm `latest` 版本；如需锁定版本，在包名后追加 `@版本号`（例如 `包名@1.0.2`）。

2. **或者：从本地源码安装（开发调试）**：

   在仓库根目录构建后按目录绝对路径安装：

```bash
pnpm install && pnpm build
```

   - **Desktop DSH**：打开 **Plugins → Add plugin**，选择 `.../integrations/dsh/weatherping` 的**绝对路径**。
   - **Web / 自建 Profile**：

```bash
# 聚合包
dsh plugin --profile web add /abs/path/to/weatherping/integrations/dsh/weatherping
```

3. **开始使用**：
   - 点击界面悬浮的**动态天气球**，可通过「一键启用办公预设」快速开启「突雨关窗」「大风提醒」（0 模型 Token）。
   - 或直接打开天气会话用自然语言下达指令，例如：*“把我的地点设在上海市浦东新区金桥，工作日 17:30 到 19:00 要下雨前 10 分钟提醒我”*。
   - 如需调整默认端口（`8790`）、数据目录或关闭桌面弹窗，可参考 [`integrations/dsh/weatherping/README.md`](integrations/dsh/weatherping/README.md) 在 profile 的 `cordis.patch.yml` 中覆盖。

### 作为服务使用

WeatherPing 核心运行在确定性规则引擎上（巡查过程 **0 模型 Token**），可独立启动服务接入任意支持 MCP 或 HTTP/SSE 的客户端：

服务端包已上架 npm：[`@weatherping/server`](https://www.npmjs.com/package/@weatherping/server)（自包含内联了核心引擎与数据源适配器，提供 `weatherping` 命令）。

- **方式 A：免安装直接运行（`npx`，注意用 `--package` 指定包名）**：

```bash
npx --package @weatherping/server weatherping serve
```

- **方式 B：全局安装 npm 包**：

```bash
npm install -g @weatherping/server
weatherping serve
```

- **方式 C：在仓库源码中运行**：

```bash
pnpm install && pnpm build
pnpm weatherping serve
```

服务默认监听 `http://127.0.0.1:8790`（数据目录 `~/.weatherping`）：

- **健康检查**：`curl http://127.0.0.1:8790/healthz`（返回 `{ ok: true, ... }`）。
- **Streamable HTTP MCP 宿主**：直接连接 `http://127.0.0.1:8790/mcp`
- **stdio MCP 宿主**：全局安装后用 `weatherping stdio-proxy`（未全局安装用 `npx --package @weatherping/server weatherping stdio-proxy`）：

```bash
weatherping stdio-proxy --url http://127.0.0.1:8790/mcp
```

常用 CLI 子命令（仅支持空格分隔的 `--flag value` 且放在子命令之后）：

```bash
weatherping serve [--config <path>] [--data-dir <path>] [--host <host>] [--port <port>]
weatherping evaluate                       # 在当前进程试算一次，不发送通知
weatherping tick                           # 立即评估一次并实际派发通知、写入快照
```

> `evaluate` / `tick` 读写的是 `--data-dir` 下的本地快照文件，**不是 RPC 调用运行中的 daemon**。

- **接入本地气候传感器（可选）**：设置 `WEATHERPING_HOME_RAIN_TOKEN` 后，硬件上报单字段 JSON 即可触发实时评估：

```bash
curl -X POST http://127.0.0.1:8790/v1/ingest/home-rain \
  -H "Authorization: Bearer $WEATHERPING_HOME_RAIN_TOKEN" \
  -H "content-type: application/json" \
  -d '{"is_precipitating":1,"wind_speed":2.6}'
```

---

## 插件支持

WeatherPing 核心服务完全与 Agent 运行平台解耦——任何支持 MCP 或 HTTP/SSE 的宿主都能直接接入。

现已支持 **DeepSeek Harness (DSH)**（`^0.3.0-rc.4 || ^0.4.0-0`，聚合包与原子插件二选一，请勿混装）：

| 图标 | 插件包 | 职责 | 文档 |
| :---: | :--- | :--- | :--- |
| <img src="integrations/dsh/weatherping/icon.svg" width="28" height="28" alt="weatherping" /> | [`@weatherping/dsh`](https://www.npmjs.com/package/@weatherping/dsh) *(推荐)* | 一体化聚合包（daemon + MCP + 通知 + UI + 独立 Preset） | [中文](integrations/dsh/weatherping/README.md) · [EN](integrations/dsh/weatherping/README.en.md) |
| <img src="integrations/dsh/weatherping-mcp/icon.svg" width="28" height="28" alt="weatherping-mcp" /> | [`@weatherping/dsh-mcp`](https://www.npmjs.com/package/@weatherping/dsh-mcp) | Daemon 生命周期托管与 10 个 MCP 工具接入 | [中文](integrations/dsh/weatherping-mcp/README.md) · [EN](integrations/dsh/weatherping-mcp/README.en.md) |
| <img src="integrations/dsh/weatherping-notifier/icon.svg" width="28" height="28" alt="weatherping-notifier" /> | [`@weatherping/dsh-notifier`](https://www.npmjs.com/package/@weatherping/dsh-notifier) | SSE 事件流中继与 macOS/Windows 原生桌面通知 | [中文](integrations/dsh/weatherping-notifier/README.md) · [EN](integrations/dsh/weatherping-notifier/README.en.md) |
| <img src="integrations/dsh/weatherping-ui/icon.svg" width="28" height="28" alt="weatherping-ui" /> | [`@weatherping/dsh-ui`](https://www.npmjs.com/package/@weatherping/dsh-ui) | 动态天气球、0 模型 Token 态势浮层与扁平会话卡片 | [中文](integrations/dsh/weatherping-ui/README.md) · [EN](integrations/dsh/weatherping-ui/README.en.md) |

独立服务端包（非 DSH 插件，供 CLI / 独立 daemon / 被 `dsh-mcp` 依赖使用）：[`@weatherping/server`](https://www.npmjs.com/package/@weatherping/server)。

---

## 开发

要求 **Node.js >= 22** 与 **pnpm 12.18.0**：

```bash
# 1. 安装依赖并构建前端 client.js 与后端 dist
pnpm install && pnpm build

# 2. 启动本地服务（默认 127.0.0.1:8790）
pnpm weatherping serve

# 3. 验证服务健康状态
curl http://127.0.0.1:8790/healthz
```

 若修改了 `integrations/dsh/weatherping-ui` 下的前端模板或样式，执行 `pnpm --filter @weatherping/dsh-ui build` 即可重新生成 `client.js`。

### 文件架构说明

```text
weatherping/
├── packages/
│   ├── core/          # L0：纯函数规则引擎、时间线、28 个气象变量与端口契约（零运行时依赖）
│   ├── adapters/      # L1：open-meteo / caiyun / 本地硬件 ingest / Webhook / 文件存储
│   ├── app/           # L2：业务 service、调度器、运行时快照与 UI 状态映射（仅 wiring 装配 adapters）
│   └── server/        # L3：HTTP / SSE / Stateless MCP / stdio-proxy / CLI 入口
├── integrations/dsh/  # DeepSeek Harness 插件家族（聚合包 + mcp / notifier / ui 原子包）
└── docs/              # 开发者参考文档与视觉资源
```

完整环境变量、HTTP/SSE 接口、MCP 工具清单与测试验证命令。
详见 **[开发者参考文档](docs/DEVELOPMENT.md)**（[English](docs/DEVELOPMENT.en.md)）。
发布 npm 包的完整流程见 **[发布指南](docs/RELEASING.md)**。

---

## 协议

本项目基于 **[MITNC](https://github.com/the-shop/mitnc)** 协议开源（MIT License，排除 Anthropic 及其关联实体）。完整条款见 [LICENSE](LICENSE)。
