/**
 * WeatherPing 读取的全部环境变量名。
 *
 * 唯一真源是仓库根的 `env-names.json`；这里与它逐项一致，
 * 由 `scripts/check-env-names.mjs` 校验，改名或新增先改契约再同步这里。
 * 代码里不再出现 `WEATHERPING_*` 字面量。
 * DSH 侧 bundle（notifier / UI）不依赖本包，各自把用到的名字收敛在
 * `lib/config.js`、`lib/daemon.js` 里（同样受契约校验），patch 的 YAML 不再重复变量名。
 */
export const ENV = {
  /** MCP、`/v1/state`、通知流的 Bearer Token；仅回环监听时可省略 */
  mcpToken: "WEATHERPING_MCP_TOKEN",
  /** 客户端连接 daemon 的 MCP 地址（DSH bundle、stdio 代理共用） */
  mcpUrl: "WEATHERPING_MCP_URL",
  host: "WEATHERPING_HOST",
  port: "WEATHERPING_PORT",
  dataDir: "WEATHERPING_DATA_DIR",
  latitude: "WEATHERPING_LATITUDE",
  longitude: "WEATHERPING_LONGITUDE",
  timeZone: "WEATHERPING_TIME_ZONE",
  locationName: "WEATHERPING_LOCATION_NAME",
  caiyunToken: "WEATHERPING_CAIYUN_TOKEN",
  homeRainToken: "WEATHERPING_HOME_RAIN_TOKEN",
  webhookUrl: "WEATHERPING_WEBHOOK_URL",
  webhookToken: "WEATHERPING_WEBHOOK_TOKEN"
} as const;
