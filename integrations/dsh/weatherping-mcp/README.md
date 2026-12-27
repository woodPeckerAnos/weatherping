<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh-mcp" />

# @weatherping/dsh-mcp

**Daemon 托管与 MCP Streamable HTTP 接入插件**

**简体中文** · [English](README.en.md) · [根 README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.md) · [开发文档](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.md)

</div>

---

在 DSH 中挂载两条 Loader 行：`weatherping-daemon`（探活已有服务或在进程内启动 daemon，提供 `weatherpingRuntime`）与 `weatherping-mcp`（由 `@deepseek-ai/dsh-mcp-client` 通过 Streamable HTTP 连接 `rt.mcpUrl` 并暴露 10 个 `mcp__weatherping__weatherping_*` 工具）。

- **探活复用**：向 `/healthz` 探活（1s 超时），命中则复用（`owned: false`，卸载不关闭外部服务）；回环未命中则进程内启动（`owned: true`，卸载优雅停机）；远端非回环地址未命中直接报错，绝不本地替代启动。

## 安装

**从 npm 安装（推荐）**：

- **Desktop DSH**：**Plugins → Add plugin** 填入 `@weatherping/dsh-mcp`。
- **Web / 自建 Profile**：`dsh plugin --profile web add @weatherping/dsh-mcp`（依赖的 `@weatherping/server` 会自动从 npm 安装）。

**从本地源码安装**：在仓库根执行 `pnpm install && pnpm build` 后，通过 Desktop GUI 或 `dsh plugin --profile web add <本目录绝对路径>` 安装。

> 本包可与 `@weatherping/dsh-notifier`、`@weatherping/dsh-ui` 搭配，但**不要与聚合包 `@weatherping/dsh` 混装**。

## 配置项（`id: weatherping-daemon`）

| 字段 | 默认值与优先级 | 说明 |
| :--- | :--- | :--- |
| `host` | `config.host` > `WEATHERPING_HOST` > YAML > `'127.0.0.1'` | 非回环必须配 Token；显式设置会抑制 `WEATHERPING_MCP_URL` |
| `port` | `config.port` > `WEATHERPING_PORT` > YAML > `8790` | `0` 为随机端口（跳过探活） |
| `token` | 非空 `config.token` > `env[server.tokenEnv]`（默认 `WEATHERPING_MCP_TOKEN`） | 用于 daemon 鉴权与 `rt.headers` |
| `dataDir` | `config.dataDir` > `WEATHERPING_DATA_DIR` > YAML > `~/.weatherping` | 快照与日志目录 |
| `config` | 未设置 | 可选 YAML 配置文件路径 |
| `mcpUrl` | `config.mcpUrl` > `WEATHERPING_MCP_URL` > `http://<host>:<port>/mcp` | 完整 MCP 目标地址 |

10 个 MCP 工具与 4 个 Resource 详情见 [开发者参考文档](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.md#3-mcp-工具与-resources-清单)。
