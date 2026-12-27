# @weatherping/server

WeatherPing 是确定性、规则驱动的天气达标监测服务：后台轮询与规则判定不消耗模型 Token，通过 HTTP / SSE / MCP（Streamable HTTP）对外提供状态与工具，并内置可独立运行的 CLI。

本包发布产物为**自包含构建**（已内联规则引擎、数据源适配器与调度服务），只需要 npm 上的公开依赖，不需要 monorepo 工作区。

- **源码与完整文档**：[github.com/woodPeckerAnos/weatherping](https://github.com/woodPeckerAnos/weatherping)
- **运行要求**：Node.js `>= 22`

## CLI 用法

全局安装后使用 `weatherping` 命令（也可不全局安装，用 `npx --package @weatherping/server weatherping ...`）：

```bash
npm install -g @weatherping/server

weatherping serve                                  # 默认监听 127.0.0.1:8790，数据目录 ~/.weatherping
weatherping serve --port 8791 --data-dir ./data     # 自定义端口与数据目录
weatherping evaluate                               # 在当前进程试算一次，不发送通知
weatherping tick                                   # 立即评估一次并实际派发通知、写入快照
weatherping stdio-proxy --url http://127.0.0.1:8790/mcp
```

> CLI 仅支持空格分隔的 `--flag value` 且放在子命令之后；`evaluate` / `tick` 读写的是 `--data-dir` 下的快照文件，不是 RPC 调用运行中的 daemon。

## 在 Node.js 中作为库使用

```js
import { ensureWeatherPingServer } from '@weatherping/server';

// 优先探活复用本机已有 daemon；没有时在当前进程内拉起
const runtime = await ensureWeatherPingServer();
console.log(runtime.mcpUrl, runtime.baseUrl);

// 用完关闭（仅关闭由本次调用拥有/创建的句柄；复用外部 daemon 时为安全 no-op）
await runtime.close();
```

- `ensureWeatherPingServer(options)`：探活复用或在当前进程拉起，返回 `{ baseUrl, mcpUrl, notificationsUrl, stateUrl, healthUrl, owned, token?, close() }`。
- `startWeatherPingServer(options)`：始终在当前进程启动一个新 daemon（端口冲突会报错）。
- 常用环境变量：`WEATHERPING_HOST`、`WEATHERPING_PORT`、`WEATHERPING_DATA_DIR`、`WEATHERPING_MCP_TOKEN`、`WEATHERPING_CAIYUN_TOKEN`、`WEATHERPING_HOME_RAIN_TOKEN`、`WEATHERPING_WEBHOOK_URL`、`WEATHERPING_WEBHOOK_TOKEN`。
- 首次启动未配置地点时不请求外部天气 API；需通过 MCP 工具 `weatherping_set_location` 与 `weatherping_rule_upsert` 设置地点和规则后开始监测。

## 在 DeepSeek Harness 中使用

一般无需直接安装本包：安装聚合包 `@weatherping/dsh`（或 `@weatherping/dsh-mcp`）会自动把本包作为依赖安装并在 DSH 进程内托管 daemon。
