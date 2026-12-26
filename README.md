# WeatherPing v1

确定性、规则驱动的天气达标主动播报服务。云端 API 与本地小型气象硬件按能力声明互补；规则引擎保持纯函数，不使用 LLM 做天气判定。

## 零配置启动

安装依赖并完成 `pnpm build` 后，启动只需一行：

```bash
node packages/server/dist/cli.js serve
```

默认监听 `127.0.0.1:8790`，数据目录为 `~/.weatherping`。健康检查是 `GET /healthz`，MCP 地址是 `http://127.0.0.1:8790/mcp`。未设置 `WEATHERPING_MCP_TOKEN` 时仅允许本地回环监听并免鉴权；设置后强制 Bearer Token。非回环监听必须配置 Token。

首次启动没有地点和规则，调度器会静默待机，不请求外部天气 API。通过 MCP 调用 `weatherping_set_location`，再用 `weatherping_rule_upsert` 创建规则即可；保存后立即唤醒评估，无需重启。本地通知始终输出到 Console 并保留最近 50 条内存记录，`weatherping_status` 展示最近 10 条。Webhook 是可选外部渠道，自身仍会重试一次，但持续失败不会阻断本地事件或规则状态提交。

## 桌面与 DSH 主动通知

daemon 提供 `GET /v1/notifications/stream` SSE 通知流；启用 MCP Token 时沿用同一 Bearer Token。连接先收到 `ready`、最多 50 条最近记录及当前 `weather_snapshot`，随后每条完成本地派发并记录的通知以 `notification` 事件推送，tick、规则/地点变化或硬件上报导致的 UI 状态变化以 `weather_snapshot` 推送。它只是本机通知中继，不会额外请求天气 API。

零 Token 前端还可读取 `GET /v1/state` 获取最小 UI 快照：配置状态、地点名称、数据时间/过期态、来源、球体状态、温度，以及规则 id/名称/开关/阶段；不包含坐标、规则表达式、日志或 Token。`stale` 表示 daemon 自身已没有任何处于 `staleAfterMinutes` 有效期内的观测（规则引擎降级的时刻）；缓存期内、空闲轮询间隔内的数据不算过期。daemon 不开放浏览器 CORS：页面只能通过 DSH Host 的同源 `/api/weatherping/*` 路由访问它，鉴权策略不变。

安装 [integrations/dsh/weatherping-notifier](integrations/dsh/weatherping-notifier/README.md) 后，DSH Host 会消费该事件流，在 macOS/Windows 上显示系统桌面通知，无需 Webhook。首次连接只建立去重基线；断线重连可补收 daemon 仍在内存中保留的最近记录。DSH 会话主动消息通过 `WEATHERPING_DSH_SESSION_ID` 显式启用，因为该路径会唤醒 Agent 并消耗模型额度。Webhook 继续作为可选的外部集成渠道。

## 自然语言 MCP 工作流

让宿主模型按口语需求依次调用即可：

1. `weatherping_set_location`：设置经纬度与 IANA 时区。
2. `weatherping_rule_upsert`：只需 `name` 和至少一条 `clauses`，其余字段使用安全默认值；返回自纠建议、预告视野警告和当前数据试算。
3. `weatherping_rule_patch`：按 `id` 深合并局部修改，例如只改阈值或 `broadcast.activeHours`。
4. `weatherping_rule_toggle`：暂停/恢复；恢复 `done`/`expired` 规则时重置为 `idle`。
5. `weatherping_status`、`weatherping_rules_list`、`weatherping_rule_delete`：查询或清理。

另有 `weatherping_evaluate`（不写状态的试算）、`weatherping_tick`（立即评估）和 `weatherping_test_notify`。资源包括 `weatherping://config`（脱敏运行配置）、`weatherping://rules`、`weatherping://state`（实时内存快照）、`weatherping://log/today`。

需要 stdio 的宿主可连接已有常驻进程：

```bash
node packages/server/dist/cli.js stdio-proxy --url http://127.0.0.1:8790/mcp
```

DeepSeek Harness 可直接安装项目内的 bundle：[integrations/dsh/weatherping-mcp](integrations/dsh/weatherping-mcp/README.md)。它把 daemon 运行在 DSH 进程内（DSH 启动即启动、关闭即停止），MCP 客户端通过插件提供的 `weatherpingRuntime` 服务连接它；该地址上已有外部 daemon 时会复用而不接管。天气球 UI 与 notifier 仍由 `WEATHERPING_MCP_URL` 推导 daemon 地址，默认 `http://127.0.0.1:8790/mcp`。

动态天气球位于 [integrations/dsh/weatherping-ui](integrations/dsh/weatherping-ui/README.md)：默认 44px 纯球态、6 秒预警胶囊、拖拽吸边、304px 极简控制浮层，以及仅挂载 weatherping 工具的独立天气 Session。DSH 页面的 CSP 为 `connect-src 'self'`，桌面端页面源为 `dsh-app://app`，因此 UI 的 Host 半在 `/api/weatherping/*` 注册仅 owner 可达的精确路由，由 Host 代为访问 daemon；Bearer Token 只留在 Host，不进入浏览器。UI 常态只消费这条同源 SSE，不轮询 MCP；只有用户显式切换规则/启用预设才经 Host 调用一次 MCP 工具，只有发送天气会话消息才消耗模型 Token。

## 进阶：环境变量

| 环境变量 | 作用 |
| --- | --- |
| `WEATHERPING_DATA_DIR` | 覆盖数据目录；也可使用 `--data-dir` |
| `WEATHERPING_HOST` / `WEATHERPING_PORT` | 覆盖监听地址/端口；也可使用 `--host` / `--port` |
| `WEATHERPING_MCP_TOKEN` | 可选 MCP Bearer Token |
| `WEATHERPING_MCP_URL` | DSH MCP、天气球 UI 与 notifier 的统一 daemon URL 真源 |
| `WEATHERPING_CAIYUN_TOKEN` | 自动启用彩云源（实况+预报、预警、每日 400 次保守配额） |
| `WEATHERPING_HOME_RAIN_TOKEN` | 自动启用 `home-rain` 本地雨量计；未设置时不装配，避免无硬件离线告警 |
| `WEATHERPING_WEBHOOK_URL` / `WEATHERPING_WEBHOOK_TOKEN` | 自动装配默认 Webhook 及可选 Token |
| `WEATHERPING_LATITUDE` / `WEATHERPING_LONGITUDE` / `WEATHERPING_TIME_ZONE` | 仅在快照没有地点时作为首次初始值；三者需同时提供 |
| `WEATHERPING_LOCATION_NAME` | 可选地点名称 |

Token 解析顺序：显式参数（CLI / 插件 `config.token`）→ 环境变量。daemon 校验与客户端请求头用的是同一个解析结果。环境变量名的唯一真源是仓库根的 `env-names.json`，`pnpm depcheck` 会校验各包常量与它一致。

默认始终启用 `open-meteo`，角色为 `both`，同时补齐当前实况和预报。默认轮询为 `pollSeconds: 180`、`idlePollSeconds: 300`，保留足够的二次确认间隔并控制日调用量。

## 可选 YAML 高级覆盖

```bash
node packages/server/dist/cli.js serve --config ./config.yaml
```

YAML 不再是启动依赖。`location` 只在快照地点为空时初始化；`sources` 按 `id` 与自动装配结果合并覆盖，可自定义多台硬件、精确 `provides` 或 `options.cumulative`；`notify.webhooks` 可配置多路通知。优先级为“内建默认值 → YAML → 环境变量 → CLI 参数”。参见不超过 30 行的 [config.example.yaml](config.example.yaml)。

规则已从 YAML 移除，不再有首次 seed。地点、规则和规则状态统一在进程内读写，并原子保存到 `${dataDir}/snapshot.json`。启动时一次加载；旧版 `rules.json` / `state.json` 可一次性导入，损坏快照会备份为 `snapshot.json.corrupt.<ts>` 后干净启动。日常 `tick()` 和 MCP 查询不读磁盘。

本地设备启用后可发送单字段帧，时间戳由服务端补齐：

```bash
curl -X POST http://127.0.0.1:8790/v1/ingest/home-rain \
  -H "Authorization: Bearer $WEATHERPING_HOME_RAIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"is_precipitating":1,"wind_speed":2.6}'
```

干湿跳变会触发防抖 tick；`clearHoldMinutes` 防止刚转干时误报，累计雨量计通过 `options.cumulative` 做差分。

独立单次命令同样不强制配置文件：

```bash
node packages/server/dist/cli.js evaluate [--config ./config.yaml]
node packages/server/dist/cli.js tick [--config ./config.yaml]
```

## 验证

```bash
pnpm build
pnpm depcheck
pnpm test
pnpm test:dsh
pnpm test:ui
pnpm test:e2e
# 或一次运行完整检查
pnpm check
```

包方向为 `core <- adapters <- app/wiring <- server`；应用业务层只依赖 core 端口，`core` 零运行时依赖。E2E 使用真实 MCP Client 和独立 daemon 进程，覆盖零配置 CRUD、播报及重启后的地点/规则/状态恢复。
