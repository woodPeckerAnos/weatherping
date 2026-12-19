# WeatherPing v1

确定性、规则驱动的天气达标主动播报服务。云端 API 与本地小型气象硬件按能力声明互补，本地高可信实况可否决近端乐观预报。规则引擎为纯函数，不使用 LLM 做判定。

## 启动

要求 Node.js >= 22 与 pnpm。

```bash
pnpm install
pnpm build
cp config.example.yaml config.yaml
export WEATHERPING_HOME_RAIN_TOKEN='replace-with-rain-token'
export WEATHERPING_MCP_TOKEN='replace-with-mcp-token'
# 修改 config.yaml 中 Webhook 地址后：
node packages/server/dist/cli.js serve --config config.yaml
```

默认监听 `127.0.0.1:8787`。健康检查为 `GET /healthz`，MCP 为 `http://127.0.0.1:8787/mcp`。示例还包含默认停用的彩云源；启用时设置 `WEATHERPING_CAIYUN_TOKEN`。

本地设备只需发送一个字段，时间戳可由服务端补齐：

```bash
curl -X POST http://127.0.0.1:8787/v1/ingest/home-rain \
  -H "Authorization: Bearer $WEATHERPING_HOME_RAIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"is_precipitating":1,"wind_speed":2.6}'
```

干湿状态跳变会触发防抖 tick。`clearHoldMinutes` 防止传感器刚转干时误报；计数累计型雨量计可配置 `options.cumulative` 做时间差分。

## CLI 与 MCP

```bash
node packages/server/dist/cli.js evaluate --config config.yaml  # 试算，不播报、不提交规则状态
node packages/server/dist/cli.js tick --config config.yaml      # 单次执行
node packages/server/dist/cli.js stdio-proxy --url http://127.0.0.1:8787/mcp
```

`stdio-proxy` 只连接已有常驻进程。若 MCP 启用了 Bearer 鉴权，代理读取 `WEATHERPING_MCP_TOKEN`。

MCP 工具：`weatherping_status`、`weatherping_rules_list`、`weatherping_rule_upsert`、`weatherping_rule_delete`、`weatherping_evaluate`、`weatherping_tick`、`weatherping_test_notify`。

MCP 资源：`weatherping://config`（脱敏）、`weatherping://rules`、`weatherping://state`、`weatherping://log/today`。

静态配置只来自 YAML 与环境变量。动态规则保存在 `data/rules.json`，YAML 中的 `rules` 仅首次播种；在线 CRUD 不会反写 YAML。密钥必须通过 `tokenEnv` 引用，禁止写入配置文件。

## 验证

```bash
pnpm check       # 类型、依赖方向、core 纯度、单元测试与真实进程 E2E
pnpm test
pnpm test:e2e
```

包方向为 `core <- adapters <- app/wiring <- server`；应用业务层只依赖 core 端口。`core` 零运行时依赖，时钟由调用方注入。停机时服务停止新请求和自调度，等待当前 tick 与状态落盘后退出。

