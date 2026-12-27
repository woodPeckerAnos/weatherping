# WeatherPing DSH 天气球

把一个已经运行的 WeatherPing daemon 接入 DSH：常驻动态天气球提供余光状态，单击打开零 Token 控制浮层，只有进入天气会话并发送消息才会调用模型。

## 准备与安装

```bash
pnpm install
pnpm build
node packages/server/dist/cli.js serve
```

daemon 默认位于 `http://127.0.0.1:8790`，MCP 为 `/mcp`，UI 状态为 `/v1/state`，通知与快照流为 `/v1/notifications/stream`。在 DSH 的 **Plugins → Add plugin** 中安装并启用三个同级 bundle：

1. `integrations/dsh/weatherping-mcp`：提供 WeatherPing MCP 工具与资源。
2. `integrations/dsh/weatherping-ui`：提供天气球、极简浮层、天气专属 Session 与 `weatherping` preset。
3. `integrations/dsh/weatherping-notifier`（可选）：提供 macOS/Windows 系统桌面通知。

UI 与 notifier 均复用 `WEATHERPING_MCP_URL`，缺省为 `http://127.0.0.1:8790/mcp`。需要修改端口时，在启动 DSH Host 前设置同一个变量；也可通过插件配置覆盖本机地址。daemon 使用 `WEATHERPING_MCP_TOKEN` 时，UI 的 Host 半复用同一 Bearer Token。

## 页面如何访问 daemon

DSH Web 页面的 CSP 是 `connect-src 'self'`，桌面端页面源是 `dsh-app://app`；页面直连 daemon 在两种载体下都会被拒绝。因此 UI 的 Host 半（`index.js`）在 DSH 的 `/api` 通道上注册仅 owner 可达的精确路由，由 Host 代为访问 daemon：

| 路由 | 方法 | 作用 |
| --- | --- | --- |
| `/api/weatherping/stream` | GET | 转发 daemon SSE（`ready` / `weather_snapshot` / `notification`），保持流式与取消 |
| `/api/weatherping/rule/toggle` | POST | 校验 `{ id, enabled }` 后调用一次 `weatherping_rule_toggle` |
| `/api/weatherping/preset` | POST | 依次创建两条办公预设规则，返回已创建列表 |
| `/api/weatherping/mute` | GET / POST | 读取或设置 notifier 的桌面静音状态 |

Bearer Token 只存在于 Host 进程，不进入浏览器、localStorage、规则或消息。页面无法选择任意 MCP 工具或参数，只能调用上表这几个固定动作。

Host 侧插件 config 也可选填 `mcpUrl`（覆盖 `WEATHERPING_MCP_URL`）、`token` 与 `headers`。鉴权优先级为 `headers` > `token` > `WEATHERPING_MCP_TOKEN`：提供 `headers` 对象（如 `{ authorization: 'Bearer ...' }` 或 `weatherpingRuntime.headers`）时直接作为请求 daemon 的请求头（键名按小写处理，不再用 `token` 或环境变量拼 `Authorization`）；未提供 `headers` 时，非空 `token` 生成 `Authorization: Bearer ...`（`token: ''` 表示不带鉴权头），否则沿用环境变量。`headers` 与 `token` 只在 Host 请求 daemon（SSE 与 MCP 工具调用）时携带，不会下发给浏览器。

## 三层交互

- **天气球**：44px，默认右侧中上部，拖拽后吸附左右边缘并持久化位置。常态以 `--wp-speed: 1.85` 放慢动效，悬停为 `0.85`，页面隐藏时暂停。新通知展开最长 18 个 Unicode 字符的单行胶囊，6 秒后缩回并保留未读角标；重放首次 `ready` 历史不会展开胶囊。悬停提示只显示功能性信息（温度、天气、断线/过期状态、静音），不出现品牌名；键盘聚焦时同样显示。
- **态势浮层**：304px 宽、22px 内边距、20px 区块间距，半透明毛玻璃面板。只有三个区块：实况与静音、监测开关、会话入口；无图表、规则表达式、日志或多层卡片。默认显示前两条规则，“查看全部 →” 展开全部监测并附带每条的状态（待机/确认中/已播报/命中中/已完成/已过期），“收起” 折叠。未配置地点或无规则时显示两步冷启动。弹出方向随球体象限翻转，长内容在浮层内滚动。
- **天气会话**：按需创建或复用一个独立 Session，使用 `weatherping` preset 的 weatherping-only 工具 allowlist。抽屉直接读取该 Session 的事件流，只展示用户本人发送的消息（`source.kind === 'user'`）与助手回复，注入的运行时上下文不显示。每轮是 20px 间距和细分割线区隔的扁平流：用户消息只有左侧竖线，助手 Markdown、工具卡片和轻反馈按事件顺序自然穿插，无 Tab 或聊天气泡。

`weatherping_rule_upsert` / `weatherping_rule_patch` 与 `weatherping_rules_list` 使用统一的动态大气任务卡：主题按命中/预警、降水/湿度、晴风的优先级选择，展示规则名、状态、带单位条件、非默认约束、首个达标时段、原始警告及折叠详情。列表卡结合同源快照补当前 phase，右上角开关直接经 Host 启停，不消耗 Token。`weatherping_evaluate` 生成精简试算卡，`weatherping_status` 生成系统概览卡；地点设置、启停、删除、tick 和测试通知只生成单行轻反馈。

天气会话在打开与发送前会通过 DSH 的模型目录读取当前主会话的 provider/model/reasoning effort，并在不同时切到同一选择；同步失败会阻止发送并显示原因。抽屉位于宿主标题栏下方，`no-drag` 命中区与 44px 的收起按钮避免 Electron 窗口拖拽区吞掉点击。天气球浮层紧凑布局并隐藏滚动条视觉，展开全部规则不再产生内层滚动区。

助手 Markdown 由零依赖渲染器转义后输出，原始 HTML 不会注入，链接仅允许 HTTP(S)，未闭合代码围栏和强调语法可安全流式显示。卡片 WebP、遮罩和可选择 DOM 前景共用同一个 `WeatherBackdropEngine`；共享 RAF 限制为 30fps，IntersectionObserver、页面可见性和 reduced-motion 会停帧，卡片卸载时注销画布。

规则开关与办公预设是经 Host 的一次显式 MCP 调用，不使用模型。后台状态变化只依赖同源 SSE 的 `weather_snapshot`，没有前端 MCP 轮询。非降水/断线类天空态切换防抖 30 秒，降水、雷暴、断线与恢复立即反映。`stale` 只在 daemon 没有任何处于 `staleAfterMinutes` 有效期内的观测时为真，调度器会在源过期边界主动唤醒并推送新快照。

## 图标样式

天气球的 11 个状态图标有两套，在态势浮层底部的「图标样式」开关切换，选择记在浏览器 `localStorage`（`weatherping.iconStyle.v1`），默认始终是 `orb`。

| 样式 | 素材 | 说明 |
| --- | --- | --- |
| `orb`（默认） | `assets/icons/*.svg` | 64px 带底盘的天气球，保持现状 |
| `glyph` | `assets/icons-glyph/*.svg` | 48px 去底盘动态矢量图标，透明底，Light/Dark 通用 |

两套共用同一套动效预算：`--wp-speed`（常态 1.85、悬停 0.85）、页面隐藏时暂停、`prefers-reduced-motion` 关闭动画。glyph 素材按原型保留固定时长，构建时由 `scripts/icon-motion.mjs` 只把关键帧时长换算成 `calc(<时长> * var(--wp-speed, 1))`，延迟和源文件不变。状态覆盖由构建脚本与 `test/icon-styles.test.js` 校验，缺任何一个状态都会让构建失败。

DSH 插件列表里的图标是静态文件（按 `<img>` 读取），不受这个开关影响：四个 bundle 的 `icon.svg` 使用家族原型的 brand / mcp / notifier / ui 图标。glyph 套装里的品牌标与聚合包的 `integrations/dsh/weatherping/icon.svg` 是同一个图标，没有重复放进 `assets/`。

## 静音与边界

“静音 1h”在浏览器记录到期时间，并通过 `/api/weatherping/mute` 调用 notifier 的 Host 服务（`weatherpingNotifier`）。静音期间不展开预警胶囊、不弹桌面通知；规则与 daemon 继续运行。显式配置的 `WEATHERPING_DSH_SESSION_ID` 会话渠道不属于桌面静音范围。再次点击可恢复；请求失败会回滚到原状态并在浮层显示原因。未安装 notifier 时静音只作用于球体。Host 重启会重置 notifier 的静音状态；已经交给操作系统的通知无法召回。

天气球位置、静音到期时间与天气 Session id 使用浏览器 `localStorage`。会话消息保存在 DSH 自己的 Session 存储中。只有打开天气会话并发送提示词才消耗 Token；打开空白抽屉、查看快照、拖拽、切换规则或静音都不会发起模型请求。daemon 缺省端口是 `8790`，全部 Host/Client 地址仍由 `WEATHERPING_MCP_URL` 覆盖。

## 开发与验证

```bash
node integrations/dsh/weatherping-ui/scripts/build.mjs
pnpm test:ui
pnpm check
```

`client.js` 是生成文件；修改 `client.template.js`、`client.css`、`lib/ui-utils.js`、`assets/` 或 `locale/*.json` 后重新构建。DSH Client 使用页面自带的 React 与 locale 服务，样式优先使用 `--dsw-alias-*`，再回退到素材的 `--wp-*` token。视觉验收应在真实 DSH 页面同时检查 Light/Dark，不以原型 HTML 截图代替。

## 与素材 manifest 的一处差异

`assets/manifest.json` 把 `offline` 写作 `sseDisconnected || dataAgeSeconds > pollSeconds * 3`。daemon 会把源数据缓存 `staleAfterMinutes`（open-meteo 默认 20 分钟），空闲时按 `idlePollSeconds`（默认 5 分钟）轮询，因此 `3 × pollSeconds`（9 分钟）在正常运行中就会成立，会把约一半时间误报为离线。实现改为：SSE 断开，或 daemon 没有任何处于有效期内的观测（`stale: true`）时显示 `offline`；调度器在源过期边界唤醒并推送新快照。优先级顺序（standby → offline → 雷暴 → 大雨 → 小雨 → 雪 → 大风 → 雾霾 → 多云 → 晴夜 → 晴）保持不变。若要严格按 9 分钟判定，需要同时把 daemon 的源刷新策略改为每 9 分钟强制拉取，这会提高外部 API 调用量。
