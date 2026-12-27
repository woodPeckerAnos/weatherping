# `@local/weatherping`（纯 YAML 一键聚合 Bundle）

一个 Bundle 装齐 WeatherPing 的全部能力：**进程内 daemon + MCP 工具 + 桌面通知 + 天气球 UI + 独立天气 Agent 预设**。

本包是**纯 YAML Bundle**：只有 `cordis.patch.yml`（以及图标、清单与说明文档），没有 `index.js`，也不会从 bundle JS 静态 `import` DSH 内置包。所有插件包名都由 DSH Loader 解析：

- `@local/weatherping-mcp`、`@local/weatherping-notifier`、`@local/weatherping-ui` 声明在 `package.json` 的 `dependencies` 里，DSH 运行时会按 bundle 的 `dependencies` 绑定这些行解析到的包；
- `@deepseek-ai/dsh-mcp-client`、`@deepseek-ai/dsh-agent-preset` 及预设内使用的 persona / tool-registry 包属于 DSH 自带安装域，直接从 DSH 安装解析，因此不写进 `dependencies` 或 `peerDependencies`。

## 包含的五行

`cordis.patch.yml` 是严格的顶层 `- insert:` 列表，一次插入 5 行：

| 行 `id` | 插件包 | 作用 |
| --- | --- | --- |
| `weatherping-daemon` | `@local/weatherping-mcp` | 探活复用已有 daemon，或在本进程内拉起 daemon，并提供 `weatherpingRuntime` 服务（地址与 `headers`） |
| `weatherping-mcp` | `@deepseek-ai/dsh-mcp-client` | `inject: [weatherpingRuntime]`，通过 `!!js` 从 runtime 读取 `mcpUrl`、`headers` 连接 MCP |
| `weatherping-notifier` | `@local/weatherping-notifier` | `inject: [weatherpingRuntime]`，通过 `!!js` 读取 `notificationsUrl`（传给 `endpoint`）与 `headers`，默认 `desktop: true` |
| `weatherping-ui` | `@local/weatherping-ui` | `inject: [weatherpingRuntime]`，通过 `!!js` 读取 `mcpUrl` 与 `headers`；Host 半代理 SSE / MCP 调用，鉴权头不进入浏览器 |
| `preset-weatherping` | `@deepseek-ai/dsh-agent-preset` | 与 `@local/weatherping-ui` 定义一致的独立天气预设（仅放行 `mcp__weatherping__*` 工具） |

三个消费方只依赖 `weatherpingRuntime` 这一服务，地址和鉴权头都来自同一个 daemon 实例，因此不需要在 patch 里写任何 `WEATHERPING_*` 环境变量字面量或明文 Token。

### 天气球前端（`dsh.client`）如何被加载

核实本机 DSH `0.3.0-rc.4` 源码的结论：

- `dsh-web-app` 的 patch 只挂载 `@deepseek-ai/dsh-client-modules`（`id: modules`）；`dsh.profile.bundles` 在 `@deepseek-ai/dsh-app-boot/src/profile.ts` 中**只用于按序叠加 bundle 的 patch 层**，不用于扫描 `dsh.client`。
- 真正扫描 `dsh.client` 的是 `@deepseek-ai/dsh-client-modules/src/index.ts`：它遍历 `ctx.loader.entries()` 中**已激活（`entry.fiber !== undefined && !entry.disabled`）的 Loader 行**，按 `entry.options.name` 解析到对应包的 `package.json`，读取 `dsh.client` 与 `exports["./client"]`。

因此本聚合包**不需要、也不应该**重复声明 `dsh.client` 或额外的 `client.js`：第 4 行 `name: '@local/weatherping-ui'` 本身就是一个活跃的 Loader 行，`dsh-client-modules` 会直接发现 `@local/weatherping-ui` 自己的 `dsh.client` 并加载它的 `./client`（模块 id 保持 `@local/weatherping-ui`，浏览器注册 id 与模块表完全一致）。反之，如果额外声明一个 `@local/weatherping` 的 `dsh.client`，既多出一个模块表条目，也无法匹配 `client.js` 里硬编码的 `id: '@local/weatherping-ui'`。

## 一键安装

前置条件（在仓库根目录执行一次）：

```sh
pnpm install
pnpm build   # 确保 packages/server/dist 与 weatherping-ui/client.js 就绪
```

安装方式任选其一：

1. **DSH 图形界面（推荐）**：打开 **Plugins → Add plugin**，选择本目录 `integrations/dsh/weatherping`，确认安装并保持启用。
2. **让 DSH 内 Agent 安装**：调用 `plugin_manager` 的 `install_bundle`，`target` 传本目录的绝对路径。
3. **CLI**：`dsh plugin --profile <profile> add /绝对路径/integrations/dsh/weatherping`（Web 用户通常是 `--profile web`，Desktop 由应用内 Plugin Manager 管理）。

安装器只会把 **`@local/weatherping` 本身**加入 profile 的 `dependencies` 和 `dsh.profile.bundles`；它的三个依赖包会由 pnpm 作为传递依赖装进 `node_modules`，但**不会**因此把三个原子包的 patch 叠加进 profile（只有 `dsh.profile.bundles` 列出的包才会贡献 patch 层）。

安装后：

- 天气球（`immediately: true`）随页面加载出现；
- 新建一个会话即可看到 `mcp__weatherping__*` 工具，或在预设选择器中切换到 **WeatherPing** 预设；
- 默认复用 `127.0.0.1:8790` 上已有的 daemon，没有则在 DSH 进程内启动；停止/卸载本 Bundle 时，由本 Bundle 拉起的 daemon 会等 `close()` 完成、释放端口后再继续卸载/热重载，外部已有 daemon 不受影响。

## 自定义与关闭单项能力

在本 profile 自己的 `cordis.patch.yml`（优先级高于所有 bundle 层）中按行 `id` 覆盖即可。注意 DSH 的 patch 规则是**整段替换 `config`**（不做深合并），所以改 `config` 里的单个字段时要写全该行需要的 `config`：

- **关闭桌面弹窗**（保留其它四行）：最省事的是禁用整行，不影响它的 `config`：

  ```yaml
  - id: weatherping-notifier
    disabled: true
  ```

  若只是想关掉系统弹窗、保留通知服务供 UI 静音按钮读取，可用 `config` 覆盖并写全三项：

  ```yaml
  - id: weatherping-notifier
    name: '@local/weatherping-notifier'
    inject: [weatherpingRuntime]
    config:
      endpoint: !!js '((rt) => rt.notificationsUrl)(ctx.get("weatherpingRuntime"))'
      headers: !!js '((rt) => rt.headers)(ctx.get("weatherpingRuntime"))'
      desktop: false
  ```

- **改 daemon 端口 / 数据目录 / Token**：只需覆盖第 1 行 `weatherping-daemon` 的 `config`（支持 `host`、`port`、`dataDir`、`config`（YAML 配置文件路径）、`mcpUrl`、`token`）。消费方全部从 `weatherpingRuntime` 读取新地址和 `headers`，会自动跟随，无需改动第 2～4 行：

  ```yaml
  - id: weatherping-daemon
    name: '@local/weatherping-mcp'
    config:
      port: 8791
      dataDir: /path/to/weatherping-data
  ```

- 如果不希望 `weatherping-mcp` 在 daemon 暂时不可用时阻塞启动审计，也可在 profile patch 中覆盖该行 `config` 里的 `failOnStartupError: false`（同样需写全 `url` / `headers` 等字段）。

## 不可与三个原子包混装

**`@local/weatherping` 与下面三个原子 Bundle 互斥，二选一，绝不能同时启用：**

- `@local/weatherping-mcp`
- `@local/weatherping-notifier`
- `@local/weatherping-ui`

原因：

1. **行 id 冲突与配置覆盖**：原子包 patch 也插入 `weatherping-daemon`、`weatherping-mcp`、`weatherping-notifier`、`weatherping-ui`、`preset-weatherping` 等同 id 行。bundle 层按 `dsh.profile.bundles` 顺序叠加时，后一层会整体替换前一层的 `config` / `inject`，可能把聚合包精心接好的 `weatherpingRuntime` 绑定覆盖回空 `config`（退回环境变量默认值），导致 MCP、通知、UI 连到不同地址或鉴权不一致。
2. **重复服务 / 重复连接**：若通过不同 id 绕过了行覆盖（例如手工在 profile patch 里再插一遍），会出现两个 daemon 托管者争抢同一端口、两个通知桥重复弹桌面通知、`weatherpingNotifier` 服务重复提供，以及重复的 MCP `serverName: weatherping` 客户端。
3. **客户端模块重复来源**：同一个浏览器包若被多个不同来源的活跃 Loader 行同时声明，DSH `dsh-client-modules` 会报 `resolves from multiple active Loader sources` 并拒绝合成。

**迁移方法**：如果之前单独装过三个原子包，先在 **Plugins** 页面卸载（或停用并移出 `dsh.profile.bundles`）`@local/weatherping-mcp`、`@local/weatherping-notifier`、`@local/weatherping-ui` 这三个顶层 Bundle，再只安装/启用 `@local/weatherping`。聚合包 `dependencies` 里仍然保留这三个包名是正常的——它们是作为代码依赖被引用，而不是作为独立 Bundle 层叠加。
