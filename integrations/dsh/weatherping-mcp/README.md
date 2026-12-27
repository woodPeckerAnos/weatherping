# WeatherPing DSH MCP bundle

这个 bundle 让 WeatherPing daemon **运行在 DSH 进程内**：DSH 启动时拉起，DSH 关闭或停用本 bundle 时关闭，不留后台进程。

## 结构

`cordis.patch.yml` 插入两行：

| 行 | 作用 |
| --- | --- |
| `weatherping-daemon`（`@local/weatherping-mcp`） | Host 插件：探活或在本进程内拉起 daemon，并提供 `weatherpingRuntime` 服务（地址与鉴权头） |
| `weatherping-mcp`（`@deepseek-ai/dsh-mcp-client`） | MCP 客户端：`inject: [weatherpingRuntime]`，等服务就绪后从该服务读取 `url` 与 `headers` |

分成两行是因为 DSH 自带包只能由 Loader 解析，bundle 自己的 JS 不能裸导入它们。

## 运行行为

- 默认地址 `http://127.0.0.1:8790/mcp`；`WEATHERPING_MCP_URL`、`WEATHERPING_HOST`、`WEATHERPING_PORT` 可改（变量名见仓库根 `env-names.json`）。
- 该地址上已有外部 daemon 时复用它，关闭 DSH 不会结束它。
- 没有则在 DSH 进程内启动；启动失败只写一条 Host 日志，MCP 行保持未激活，notifier / UI 会继续重试。
- 数据目录默认 `~/.weatherping`，可用 `WEATHERPING_DATA_DIR` 覆盖。
- `weatherping-daemon` 行的 `config` 还可选传 `host`、`port`、`dataDir`、`config`（YAML 配置文件路径）、`mcpUrl` 与 `token`；全部省略时行为与零配置完全一致。显式 `host`/`port` 优先于环境变量 `WEATHERPING_MCP_URL`，显式 `mcpUrl` 优先于 `host`/`port`。

## 安装与验证

1. 在 DSH 中打开 **Plugins → Add plugin**，选择本目录。
2. 安装并启用后，新建一个会话。
3. 对助手说“查询 WeatherPing 当前状态”。

工具以 `mcp__weatherping__` 为前缀，例如：

- `mcp__weatherping__weatherping_status`
- `mcp__weatherping__weatherping_set_location`
- `mcp__weatherping__weatherping_rule_upsert`
- `mcp__weatherping__weatherping_rule_patch`
- `mcp__weatherping__weatherping_rule_toggle`

可以继续用自然语言完成“设地点 → 建规则 → 试算 → 修改 → 暂停/恢复 → 查看状态”。读取 `weatherping://state` 资源可检查实时内存快照。

## 桌面主动通知

本 bundle 提供 MCP 工具和资源连接，不负责桌面弹窗。需要 macOS/Windows 系统通知时，请同时安装同级的 [weatherping-notifier](../weatherping-notifier/README.md)；它通过 daemon 的本地通知事件流工作，无需 Webhook。安装后可用本 bundle 的 `weatherping_test_notify` 发送测试消息，并以实际看到系统弹窗为确认依据。

## 鉴权与权限

Token 由 `@weatherping/server` 解析一次，顺序是 **`weatherping-daemon` 行的 `config.token` → 环境变量 `WEATHERPING_MCP_TOKEN`**。解析出的同一个值既交给 daemon 做 Bearer 校验，也通过 `weatherpingRuntime` 交给 MCP 客户端行作为 `Authorization` 头，所以服务端和客户端不会不一致。

- 未设置 Token 时，daemon 只监听本地回环地址，不校验请求头。
- 设置后，`/mcp`、`/v1/state`、`/v1/notifications/stream` 都要求 `Authorization: Bearer <token>`；`/healthz` 不鉴权。
- notifier 与 UI 只读环境变量，所以推荐把 Token 放进 DSH Host 的环境变量，不要把明文写进 patch。macOS 图形界面直接启动的 DSH 不一定继承 shell 环境，需要 `launchctl setenv` 或从带该变量的 shell 启动。

如果 MCP 写操作出现 `EPERM`，说明 DSH 进程对数据目录没有写权限；给 DSH 进程设置可写的 `WEATHERPING_DATA_DIR` 后重启 DSH。

停用 bundle 会同时停止进程内的 daemon、移除 MCP 工具和资源连接；不会删除 `snapshot.json`，重新启用后地点、规则和状态会恢复。外部 daemon 不受影响。
