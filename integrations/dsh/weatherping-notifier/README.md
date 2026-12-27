# WeatherPing DSH 桌面通知

这个 Host-only bundle 把 WeatherPing daemon 的通知推送到 macOS/Windows 系统桌面。它与 `weatherping-mcp` 可以并存：MCP bundle 在 DSH 进程内运行 daemon 并负责助手的查询和规则操作，本 bundle 只负责通知派发，不创建第二个天气服务，也不请求天气 API。

## 启动与安装

daemon 由 `weatherping-mcp` bundle 随 DSH 启动，不需要单独执行 `pnpm weatherping serve`。只有当你要把通知桥连到 DSH 之外的独立 daemon 时，才需要自己启动一个；同一端口不要重复启动。

在 DSH 中打开 **Plugins → Add plugin**，选择本目录。默认连接：

```text
http://127.0.0.1:8790/v1/notifications/stream
```

确保 `weatherping-mcp` 也已安装并连接后，调用 `weatherping_test_notify`。macOS 使用系统自带 `osascript`，Windows 使用系统自带 PowerShell/WinRT Toast；首次使用时请在系统通知设置中允许对应来源。通知不会主动聚焦或切换窗口。

MCP 返回 `{ ok: true }` 只表示 daemon 已接受测试消息，不代表桌面弹窗已被看到；请肉眼确认“WeatherPing 测试 / 通知链路工作正常”。若未弹出，请检查系统通知权限、专注模式和 DSH Host 控制台中的 `WeatherPing notification` 警告。

## 配置

| 配置/环境变量 | 作用 |
| --- | --- |
| `WEATHERPING_MCP_URL` | 与 MCP/UI 共用 daemon URL 真源，默认 `http://127.0.0.1:8790/mcp` |
| `WEATHERPING_EVENTS_URL` | 可选；显式覆盖通知事件流 URL |
| `WEATHERPING_MCP_TOKEN` | daemon 设置 Token 时，事件流沿用同一 Bearer Token |
| `headers` | 可选（插件 config）；显式请求头对象，优先级最高，直接随事件流请求发送（键名按小写处理，如 `{ authorization: 'Bearer ...' }`，可直接使用 `weatherpingRuntime.headers`）；提供后不再用 `token` 或环境变量拼鉴权头（传 `{}` 即不带鉴权头） |
| `token` | 可选（插件 config）；未提供 `headers` 时优先使用的 Bearer Token；显式设为 `''` 时不带鉴权头 |
| `tokenEnv` | 可选（插件 config）；未提供 `headers` 和 `token` 时读取 Token 的环境变量名，默认 `WEATHERPING_MCP_TOKEN` |
| `desktop` | 默认 `true`；在插件 config 中设为 `false` 可关闭系统桌面通知 |
| `reconnectDelayMs` | 断线重连间隔，默认 2000 ms，限制在 250–60000 ms |
| `retryDelayMs` | 投递重试的基础间隔，默认 5000 ms，最多尝试 3 次 |
| `WEATHERPING_DSH_SESSION_ID` | 可选；同时把提醒送入指定 DSH 会话并唤醒 Agent |

DSH 会话路径通过 `sessionController.prompt()` 投递，**会触发模型回复并消耗额度**，所以默认关闭。图形界面启动的 DSH 不一定继承 shell 环境；如使用这些变量，请从具有对应环境的入口启动 DSH，或修改 bundle 的 `cordis.patch.yml`。

## 去重、补收与边界

- 首次连接的 `ready` 只建立基线，不重放旧通知。
- 实时事件和后续重连的最多 50 条最近记录按时间、规则、级别、标题和正文去重；内存最多保留 200 个已投递键。
- 每个事件最多投递 3 次，默认等待 5 秒和 10 秒后重试。只有至少一个渠道接受后才标记为已投递；全部失败会写入 DSH Host 日志，并保留到后续重连时再次尝试。
- daemon 的通知记录仍是内存数据；如果 daemon 自身退出，退出期间产生的通知无法在重启后补发。
- 桌面派发是 best-effort：系统专注模式、通知权限或 OS 组件失败可能影响最终展示。
- ConsoleMemoryNotifier 始终保留；Webhook 仍是可选外部渠道，其持续失败不会阻断桌面事件或规则状态提交。
- 停用本 bundle 只停止 DSH 通知桥，不会暂停天气规则或停止 daemon。停用或 DSH 未运行期间的提醒在恢复后不会补播；重新启用时的首个 `ready` 会重新建立基线。

安装天气球 UI 后，浮层“静音 1h”通过 DSH 同源路由 `/api/weatherping/mute` 调用本 bundle 提供的 `weatherpingNotifier` Host 服务（`muteFor` / `unmute` / `snapshot`），不使用模型。静音期间的通知会正常去重且不在恢复后补播；再次点击可提前恢复。静音只抑制桌面渠道，不停止 daemon 或规则。
