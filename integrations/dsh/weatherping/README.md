<div align="center">

<img src="icon.svg" width="52" height="52" alt="@weatherping/dsh" />

# @weatherping/dsh

**DeepSeek Harness 一体化天气监控聚合插件（推荐入口）**

**简体中文** · [English](README.en.md) · [根 README](https://github.com/woodPeckerAnos/weatherping/blob/main/README.md) · [开发文档](https://github.com/woodPeckerAnos/weatherping/blob/main/docs/DEVELOPMENT.md)

</div>

---

纯 YAML Bundle（`cordis.patch.yml`），安装一个包即自动装配完整 WeatherPing 体验：

| 行 `id` | 实际包 | 作用 |
| :--- | :--- | :--- |
| `weatherping-daemon` | `@weatherping/dsh-mcp` | 探活复用或进程内启动 daemon（默认 `:8790`），提供 `weatherpingRuntime` |
| `weatherping-mcp` | `@deepseek-ai/dsh-mcp-client` | 通过 Streamable HTTP 连接 `rt.mcpUrl`，挂载 10 个 MCP 工具 |
| `weatherping-notifier` | `@weatherping/dsh-notifier` | 消费 SSE 流，投递 macOS/Windows 原生桌面通知 |
| `weatherping-ui` | `@weatherping/dsh-ui` | 提供动态天气球、零模型 Token 浮层与扁平天气会话抽屉 |
| `preset-weatherping` | `@deepseek-ai/dsh-agent-preset` | 注册隔离的 `WeatherPing` Agent Preset（仅放行 10 个天气工具） |

## 安装

**从 npm 安装（推荐）**：

- **Desktop DSH**：**Plugins → Add plugin** 填入包名 `@weatherping/dsh`（或 Agent `install_bundle` 传 `@weatherping/dsh`）。
- **Web / 自建 Profile**：`dsh plugin --profile web add @weatherping/dsh`

**从本地源码安装（开发调试）**：先在仓库根执行 `pnpm install && pnpm build`：

- **Desktop DSH**：**Plugins → Add plugin** 选择本目录**绝对路径**。
- **Web / 自建 Profile**：`dsh plugin --profile web add /abs/path/to/weatherping/integrations/dsh/weatherping`

> **请勿与三个原子包混装**：Loader 行 `id` 重叠且无代码级互斥守卫；后装的原子 `notifier`/`ui` 会覆盖聚合包行并丢失 `!!js rt.*` 绑定。

## 自定义配置

聚合包自身无顶层 `config` 对象，如需改端口或关桌面通知，请在 profile 的 `cordis.patch.yml` 按行 `id` 覆盖（覆盖 `notifier`/`ui` 时须保留 `inject: [weatherpingRuntime]` 与 `rt.*` 表达式）：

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

各子模块详细配置见：[weatherping-mcp](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-mcp/README.md) · [weatherping-notifier](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-notifier/README.md) · [weatherping-ui](https://github.com/woodPeckerAnos/weatherping/blob/main/integrations/dsh/weatherping-ui/README.md)。
