import { randomUUID } from 'node:crypto';

export const DEFAULT_MCP_URL = 'http://127.0.0.1:8790/mcp';
/** 本 bundle 用到的环境变量名集中在这里，patch 的 YAML 不再重复；与仓库根 env-names.json 一致，由 scripts/check-env-names.mjs 校验。 */
export const MCP_URL_ENV = 'WEATHERPING_MCP_URL';
export const MCP_TOKEN_ENV = 'WEATHERPING_MCP_TOKEN';

/** One environment variable is the source of truth for every local channel. */
export function daemonBaseUrl(mcpUrl = DEFAULT_MCP_URL) {
  const url = new URL(mcpUrl || DEFAULT_MCP_URL);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/mcp\/?$/, '').replace(/\/$/, '');
  return url.href.replace(/\/$/, '');
}

function lowerCaseHeaders(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) result[key.toLowerCase()] = String(value);
  }
  return result;
}

/** Host-only auth headers for daemon calls: explicit `headers` > `token` bearer. */
export function resolveDaemonHeaders(source = {}) {
  const custom = source.headers;
  if (custom !== null && typeof custom === 'object' && !Array.isArray(custom)) {
    return lowerCaseHeaders(custom);
  }
  return source.token ? { authorization: `Bearer ${source.token}` } : {};
}

/** Host-only connection facts; the browser never receives the token. */
export function resolveDaemonConfig(config = {}, env = process.env) {
  const configuredUrl = typeof config.mcpUrl === 'string' && config.mcpUrl ? config.mcpUrl : undefined;
  const configuredToken = typeof config.token === 'string' ? config.token : undefined;
  const mcpUrl = configuredUrl ?? env[MCP_URL_ENV] ?? DEFAULT_MCP_URL;
  const headers = config.headers !== null && typeof config.headers === 'object' && !Array.isArray(config.headers)
    ? lowerCaseHeaders(config.headers)
    : undefined;
  return {
    mcpUrl,
    baseUrl: daemonBaseUrl(mcpUrl),
    token: configuredToken ?? env[MCP_TOKEN_ENV] ?? '',
    ...(headers ? { headers } : {}),
  };
}

export class DaemonError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'DaemonError';
    this.status = status;
  }
}

/** One explicit MCP tool call; the page cannot choose arbitrary tools or arguments. */
export async function callDaemonTool({ mcpUrl, token = '', headers, name, args = {}, signal, fetcher = fetch }) {
  let response;
  try {
    response = await fetcher(mcpUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...resolveDaemonHeaders({ headers, token }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args },
      }),
      signal,
    });
  } catch (error) {
    throw new DaemonError(`WeatherPing daemon 不可达：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new DaemonError(`WeatherPing MCP HTTP ${response.status}`);
  const envelope = await response.json();
  if (envelope?.error) throw new DaemonError(envelope.error.message || 'WeatherPing MCP 调用失败');
  const result = envelope?.result;
  const text = result?.content?.find((part) => part.type === 'text')?.text;
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (result?.isError || payload?.ok === false) {
    const reason = typeof payload?.error === 'string' ? payload.error : payload?.error?.message;
    throw new DaemonError(reason || '规则操作失败', 422);
  }
  return payload;
}

/** The two office monitors the cold-start action creates. */
export function officePresetRules() {
  return [
    {
      name: '突雨关窗',
      clauses: [{ kind: 'metric', variable: 'precipitation_rate', op: 'gte', value: 0.2 }],
      horizonMinutes: 60,
      broadcast: { leadMinutes: 10, confirmTicks: 1, cooldownMinutes: 60 },
    },
    {
      name: '大风提醒',
      clauses: [{ kind: 'metric', variable: 'wind_speed', op: 'gte', value: 8 }],
      broadcast: { confirmTicks: 1, cooldownMinutes: 60 },
    },
  ];
}
