export const DEFAULT_MCP_URL = 'http://127.0.0.1:8790/mcp';
/** 本 bundle 用到的环境变量名集中在这里，patch 的 YAML 不再重复；与仓库根 env-names.json 一致，由 scripts/check-env-names.mjs 校验。 */
export const MCP_URL_ENV = 'WEATHERPING_MCP_URL';
export const EVENTS_URL_ENV = 'WEATHERPING_EVENTS_URL';
export const MCP_TOKEN_ENV = 'WEATHERPING_MCP_TOKEN';
export const DSH_SESSION_ENV = 'WEATHERPING_DSH_SESSION_ID';

/** One environment variable is the source of truth for every local channel. */
export function daemonBaseUrl(mcpUrl = process.env[MCP_URL_ENV] || DEFAULT_MCP_URL) {
  const url = new URL(mcpUrl);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/mcp\/?$/, '').replace(/\/$/, '');
  return url.href.replace(/\/$/, '');
}

export function notificationsUrl(mcpUrl, override) {
  return override || `${daemonBaseUrl(mcpUrl)}/v1/notifications/stream`;
}

/** patch 未显式给 endpoint 时使用：事件流地址变量 > 由 MCP 地址推导。 */
export function defaultNotificationsUrl() {
  return process.env[EVENTS_URL_ENV] || notificationsUrl();
}
