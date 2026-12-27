# WeatherPing 开发者参考文档

**简体中文** · [English](DEVELOPMENT.en.md) · [返回根 README](../README.md)

本文档集中收录 WeatherPing 的环境变量、YAML 与 CLI 规范、HTTP/SSE 接口、MCP 工具与资源清单，以及架构约束与验证命令。

---

## 1. 环境变量与配置

`env-names.json` 契约共定义 **15 个** `WEATHERPING_*` 变量（由 `scripts/check-env-names.mjs` 静态校验），此外支持 YAML/插件 config 中通过 `tokenEnv` 指定动态环境变量名。

### 1.1 全部环境变量

| 环境变量 | 默认值 | 作用域 | 说明与边界 |
| :--- | :--- | :--- | :--- |
| `WEATHERPING_HOST` | `'127.0.0.1'` | server / mcp | 监听地址；非 `127.0.0.1`/`localhost`/`::1` 时必须配置 Token |
| `WEATHERPING_PORT` | `8790` | server / mcp | 整数 `0..65535`（`0` 表示随机端口并跳过探活）；空串会被 `Number("")` 转为 `0` |
| `WEATHERPING_DATA_DIR` | `~/.weatherping` | server / mcp | `snapshot.json` 与当日日志目录 |
| `WEATHERPING_MCP_TOKEN` | 未设置 | server / 全部插件 | `/mcp`、`/v1/state`、`/v1/notifications/stream` 默认 Bearer Token（`server.tokenEnv` 可改变量名） |
| `WEATHERPING_MCP_URL` | `http://127.0.0.1:8790/mcp` | `stdio-proxy` / mcp / notifier / ui | 上游 MCP 目标 URL（**不影响 `serve` 绑定地址**；在 `weatherping-mcp` 中显式传 `host`/`port` 会抑制该变量） |
| `WEATHERPING_EVENTS_URL` | 由 `MCP_URL` 推导 | notifier | 显式覆盖 SSE 事件流地址 |
| `WEATHERPING_DSH_SESSION_ID` | `""` | notifier | 非空时启用 DSH 会话主动唤醒（`sessionController.prompt`，**会消耗模型 Token**） |
| `WEATHERPING_CAIYUN_TOKEN` | 未设置 | server | 非空自动装配 `caiyun` 源（实况+预报+预警，默认日配额 400、过期 15m） |
| `WEATHERPING_HOME_RAIN_TOKEN` | 未设置 | server | 非空自动装配 `home-rain` `http-ingest` 源并作 `/v1/ingest/home-rain` Bearer 鉴权 |
| `WEATHERPING_WEBHOOK_URL` | 未设置 | server | 非空且 YAML 未提供 `notify.webhooks` 时自动装配默认 Webhook |
| `WEATHERPING_WEBHOOK_TOKEN` | 未设置 | server | 非空时默认 Webhook 附带 `Authorization: Bearer` |
| `WEATHERPING_LATITUDE` / `WEATHERPING_LONGITUDE` / `WEATHERPING_TIME_ZONE` | 未设置 | server | 三者必须同时提供；整体覆盖 YAML `location`，且**仅在快照无地点时**作为初始值写入 |
| `WEATHERPING_LOCATION_NAME` | 未设置 | server | 仅在经纬度与时区三件套齐全时生效 |

### 1.2 可选 YAML 覆盖（`config.example.yaml`）

- 支持顶层键：`location`、`storage.dataDir`、`scheduler`（`pollSeconds: 180`、`idlePollSeconds: 300`）、`sources`、`notify.webhooks`、`server`（`host`、`port`、`tokenEnv`、`ingestRatePerMinute: 60`）。
- 优先级：**内建默认 → YAML → 环境变量 → CLI/显式参数**。
- 约束与注意点：
  - YAML 中出现 `rules` 键直接抛错（规则仅通过 MCP 管理，状态统一保存在 `${dataDir}/snapshot.json`）。
  - YAML 不可写明文 `server.token`，必须通过 `tokenEnv` 指向环境变量。
  - `notify.webhooks` 始终**追加在**默认的 `ConsoleMemoryNotifier`（控制台 + 内存最近 50 条）之外，不会替代后者；Webhook 默认超时 `5000ms`、最多重试 1 次（总计 2 次），失败不阻断规则提交。
  - `sources` 按 `id` 浅合并覆盖；直接使用 `config.example.yaml` 覆盖 `home-rain` 时需确保已设置非空 `WEATHERPING_HOME_RAIN_TOKEN`，否则缺少基础字段会校验报错。

### 1.3 CLI 子命令与解析约束

入口 `packages/server/dist/cli.js`（或 `pnpm weatherping`）。解析器手写，**仅支持空格分隔的 `--flag value` 放在子命令之后**；不支持 `--flag=value`、短选项（`-h`/`-p`）、`--help`/`--version`（会以退出码 1 打印 Usage）或 `--token`。

| 子命令 | 生效标志 | 行为说明 |
| :--- | :--- | :--- |
| `serve` | `--config` `--data-dir` `--host` `--port` | 启动 HTTP daemon（不探活复用，端口占用直接退出码 1），收到 `SIGINT`/`SIGTERM` 优雅停机（忽略 `--url`） |
| `evaluate` | `--config` `--data-dir` `--host` `--port` | **当前 CLI 进程内**读写 `dataDir` 快照并试算所有启用规则，输出 `DryRunResult[]` JSON，不播报不提交状态 |
| `tick` | 同上 | **当前 CLI 进程内**执行单轮 `service.tick()`，实际派发通知并提交快照，输出 `TickReport` JSON（非 RPC 调用运行中 daemon） |
| `stdio-proxy` | `--url`（及配置校验用标志） | 不拉起 daemon；代理 stdin/stdout MCP 请求（`tools/list`、`tools/call`、`resources/list`、`resources/read`）至上游 Streamable HTTP `/mcp` |

---

## 2. HTTP 路由与 SSE 协议

### 2.1 Daemon HTTP 路由（默认 `127.0.0.1:8790`）

纯 HTTP，无 CORS，无静态文件服务，JSON 请求体上限 `1 MiB`，严格匹配路径（区分大小写、无尾斜杠）。停机阶段除 `GET /healthz` 返回 `503 (ok:false)` 外，其余请求一律在鉴权前返回 `503`。

| Method & Path | 鉴权顺序 | 成功响应 / 错误码 |
| :--- | :--- | :--- |
| `GET /healthz` | 永不鉴权 | `200` `{ ok, uptimeSeconds, ...service.status() }`；非 GET 返回 `404` |
| `GET /v1/state` | 全局 Bearer（设 Token 时）→ Method | `200` `WeatherUiSnapshot`（不含坐标、规则子句和日志）；错 Token `401`，非 GET `405` |
| `GET /v1/notifications/stream` | Method → 全局 Bearer | `200` SSE 长连接；非 GET 先 `405`，错 Token `401` |
| `POST /v1/ingest/:sourceId` | 已注册 `http-ingest` 源 → 该源专属 `env[tokenEnv]` Bearer → 每源限流（默认 60/min） | `200` `{ ok:true, wetTransition, payload }`；干湿跳变触发 `scheduler.wake()`。未知源 `404`、错 Token `401`、限流 `429`、非法帧 `400` |
| `POST /mcp` | 全局 Bearer → Method | Stateless MCP Streamable HTTP（每次 POST 新建 server 与 transport）；非 POST `405` JSON-RPC 错误 |

### 2.2 SSE `/v1/notifications/stream` 事件帧

建连首行写入 `retry: 2000`，每 `20s` 发送 `: keep-alive` 注释心跳（无 `id:` 字段，不支持 `Last-Event-ID`），仅发送 3 种命名事件：

| `event` | 触发时机 | `data` 内容 |
| :--- | :--- | :--- |
| `ready` | 建连后立刻发 1 次 | `{ recentNotifications }`：内存保留队列（按新→旧倒序、最多 50 条，重启清空），供建基线与断线补收 |
| `weather_snapshot` | `ready` 后立即发 1 次，之后每次 UI 快照变化 | `WeatherUiSnapshot`（经 `JSON.stringify` 去重，无变化不重复推） |
| `notification` | 必需通知器完成记录后实时触发 | `{ level: "forecast"\|"met"\|"service", title, body, ruleId, meta, at }` |

### 2.3 DSH Host 代理路由（由 `@weatherping/dsh-ui` 挂在 DSH `/api`）

仅允许 DSH Owner 同源访问，浏览器不接触 daemon Token：
- `GET /api/weatherping/stream`：流式代理 daemon SSE
- `POST /api/weatherping/rule/toggle`：校验 `{ id, enabled }` 并调 MCP `weatherping_rule_toggle`
- `POST /api/weatherping/preset`：顺序调 2 次 `weatherping_rule_upsert` 创建 `突雨关窗` 与 `大风提醒`
- `GET` / `POST /api/weatherping/mute`：读写 `weatherpingNotifier` 内存静音时间（默认 60m，范围 `(0, 1440]`）

---

## 3. MCP 工具与 Resources 清单

MCP Server 标识：`{ name: "weatherping", version: "1.0.0" }`，未实现 MCP Prompts 与 Resource 模板/订阅。

### 3.1 10 个 MCP 工具（DSH 中以 `mcp__weatherping__<raw_name>` 暴露）

| Raw Tool 名 | 关键参数 | 返回与副作用 |
| :--- | :--- | :--- |
| `weatherping_status` | `{}` | 地点、源健康与配额、规则状态汇总与最新 **10** 条通知（只读） |
| `weatherping_rules_list` | `{}` | 全部 `Rule[]`（只读） |
| `weatherping_set_location` | `latitude`, `longitude`, `timeZone`, `name?` | 校验 IANA 时区，保存并异步 `wake()` |
| `weatherping_rule_upsert` | `name`, `clauses`（≥1）及可选字段 | 自动补默认值与 slug+hash `id`，保存 + `wake()`，返回 `warnings`、`trial` 或 `nextStep` |
| `weatherping_rule_patch` | `id`, `patch` | 局部深合并（数组整替换，禁原型污染），保存 + `wake()`，启用时附带 `trial` |
| `weatherping_rule_toggle` | `id`, `enabled` | 启停 + `wake()`；恢复 `done`/`expired` 时重置为 `idle` |
| `weatherping_rule_delete` | `ruleId` *(非 `id`)* | 删除规则与状态；不存在时返回 `{ deleted: false }`（`isError` 不为 true） |
| `weatherping_evaluate` | `ruleId?` | 裸数组 `DryRunResult[]`，不播报不提交状态 |
| `weatherping_tick` | `{}` | 裸 `TickReport`，实际派发并落盘 |
| `weatherping_test_notify` | `ruleId?` | 发送 `service` 级别测试通知，返回 `{ ok: true }` |

### 3.2 4 个只读 Resources

| URI | MIME | 说明 |
| :--- | :--- | :--- |
| `weatherping://config` | `application/json` | 脱敏配置（匹配 token/secret/password/authorization/api_key 的键替换为 `"***"`） |
| `weatherping://rules` | `application/json` | 当前内存完整规则数组 |
| `weatherping://state` | `application/json` | 完整 `RuntimeSnapshot`（区别于 `/v1/state` 的最小 UI 快照） |
| `weatherping://log/today` | `text/plain` | 当日日志文件原文（按地点时区计算日期） |

> **DSH Preset 边界**：`preset-weatherping` 白名单只放行 10 个 `mcp__weatherping__weatherping_*` 工具，不含 `read_mcp_resource` 等共享资源工具；在普通会话（启用 `dsh-mcp-resources` 时）中可直接读取上述 4 个 URI。

---

## 4. 架构分层与验证命令

```text
@weatherping/core      (L0：28 个核心变量、时间线、纯函数规则与端口，禁 node:* / process.env / Date.now / Math.random)
        ↑
@weatherping/adapters  (L1：open-meteo / caiyun / http-pull / http-ingest / webhook / memory-notifier / file-store)
        ↑
@weatherping/app       (L2：service / scheduler / runtime-store / ui-state；仅 src/wiring 装配 adapters)
        ↑
@weatherping/server    (L3：HTTP / SSE / Stateless MCP / stdio-proxy / CLI / ensureWeatherPingServer)
```

全量开发与门禁命令（Node.js `>= 22`、`pnpm@12.18.0`）：

```bash
pnpm install        # 安装依赖并建立 workspace 包根链接（@weatherping/server 经 exports 指向 packages/server/dist）
pnpm build          # 重建 weatherping-ui/client.js + tsc -b packages/*/dist
pnpm typecheck      # 项目引用与 e2e 类型检查
pnpm depcheck       # dependency-cruiser + core 纯度 + env-names.json 契约检查
pnpm test           # 全量 workspace 单元测试
pnpm test:dsh       # mcp + notifier 测试
pnpm test:ui        # UI 测试 + client.js / index.js 语法检查（不自动先 build）
pnpm test:e2e       # 先 build 再运行真实子进程 daemon + MCP Client 端到端测试
pnpm check          # 完整串联门禁
```

## 5. 发布边界与 npm 发布

公开发布共 5 个包（全部位于 `@weatherping` scope 下）：

- `@weatherping/server`：唯一从 `packages/` 发布的包。`prepack` 会运行 `packages/server/scripts/build-release.mjs`，用 `tsdown` 把私有的 `core` / `adapters` / `app` 内联进 `release-dist/`，只保留 `yaml`、`zod`、`@modelcontextprotocol/sdk` 三个外部 npm 依赖；本地开发仍走 `tsc -b` 产出的 `dist/`（`publishConfig.linkDirectory: false` 保证 workspace 软链指向包根）。
- `@weatherping/dsh`、`@weatherping/dsh-mcp`、`@weatherping/dsh-notifier`、`@weatherping/dsh-ui`：四个 DSH 插件包，去掉 `private` 后发布；聚合包对原子包的 `workspace:*` 与 mcp 对 server 的 `workspace:*` 会在 `pack`/`publish` 时改写为具体版本号。

`@weatherping/core`、`@weatherping/adapters`、`@weatherping/app` 已设为 `private: true`，不会被 `pnpm publish` 发布。

完整步骤、打包校验与发布顺序见 [发布指南](RELEASING.md)。
