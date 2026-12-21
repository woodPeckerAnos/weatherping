export const DEFAULT_MCP_URL = 'http://127.0.0.1:8790/mcp';

/** One environment variable is the source of truth for every local channel. */
export function daemonBaseUrl(mcpUrl = process.env.WEATHERPING_MCP_URL || DEFAULT_MCP_URL) {
  const url = new URL(mcpUrl);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/mcp\/?$/, '').replace(/\/$/, '');
  return url.href.replace(/\/$/, '');
}

export function notificationsUrl(mcpUrl, override) {
  return override || `${daemonBaseUrl(mcpUrl)}/v1/notifications/stream`;
}
