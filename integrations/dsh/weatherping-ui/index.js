import { DaemonError, callDaemonTool, officePresetRules, resolveDaemonConfig, resolveDaemonHeaders } from './lib/daemon.js';

export const name = 'weatherping-ui';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}

async function readJson(request) {
  try {
    const value = await request.json();
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function failure(error) {
  const status = error?.status;
  return json({ error: error instanceof Error ? error.message : String(error) }, Number.isInteger(status) ? status : 500);
}

/** The DSH bridge does not catch route rejections; every route answers instead. */
function guarded(handler) {
  return async (request) => {
    try {
      return await handler(request);
    } catch (error) {
      return failure(error);
    }
  };
}

function unreachable(error) {
  return new DaemonError(`WeatherPing daemon 不可达：${error instanceof Error ? error.message : String(error)}`, 502);
}

/**
 * Owner-only exact routes below `/api`. The page reaches the daemon only
 * through its own DSH origin, so tokens and custom auth headers never enter
 * the browser and the page needs no cross-origin access to the daemon.
 */
export function createRoutes(daemon, dependencies = {}) {
  const fetcher = dependencies.fetch ?? fetch;
  const getNotifier = dependencies.getNotifier ?? (() => undefined);
  const authHeaders = resolveDaemonHeaders(daemon);
  return [
    {
      path: '/api/weatherping/stream',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: guarded(async (request) => {
        let upstream;
        try {
          upstream = await fetcher(`${daemon.baseUrl}/v1/notifications/stream`, {
            headers: { accept: 'text/event-stream', ...authHeaders },
            signal: request.signal,
          });
        } catch (error) {
          throw unreachable(error);
        }
        if (!upstream.ok || !upstream.body) return json({ error: `WeatherPing daemon HTTP ${upstream.status}` }, 502);
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-store',
            'x-accel-buffering': 'no',
          },
        });
      }),
    },
    {
      path: '/api/weatherping/rule/toggle',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const body = await readJson(request);
        if (!body || typeof body.id !== 'string' || body.id === '' || typeof body.enabled !== 'boolean') {
          return json({ error: 'invalid request' }, 400);
        }
        const payload = await callDaemonTool({
          mcpUrl: daemon.mcpUrl, token: daemon.token, headers: daemon.headers, fetcher, signal: request.signal,
          name: 'weatherping_rule_toggle', args: { id: body.id, enabled: body.enabled },
        });
        return json({ ok: true, rule: payload?.rule ?? null });
      }),
    },
    {
      path: '/api/weatherping/preset',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const created = [];
        try {
          for (const rule of officePresetRules()) {
            await callDaemonTool({
              mcpUrl: daemon.mcpUrl, token: daemon.token, headers: daemon.headers, fetcher, signal: request.signal,
              name: 'weatherping_rule_upsert', args: rule,
            });
            created.push(rule.name);
          }
          return json({ ok: true, created });
        } catch (error) {
          const status = error?.status;
          return json({ error: error instanceof Error ? error.message : String(error), created },
            Number.isInteger(status) ? status : 502);
        }
      }),
    },
    {
      path: '/api/weatherping/mute',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: guarded(async (request) => {
        const notifier = getNotifier();
        if (request.method === 'GET') {
          const mutedUntil = notifier ? notifier.snapshot()?.mutedUntil : null;
          return json({ ok: true, desktop: Boolean(notifier), mutedUntil: notifier && typeof mutedUntil !== 'number' ? 0 : mutedUntil ?? null });
        }
        const body = await readJson(request);
        if (!body || typeof body.muted !== 'boolean') return json({ error: 'invalid request' }, 400);
        if (!notifier) return json({ ok: true, desktop: false, mutedUntil: null });
        if (!body.muted) return json({ ok: true, desktop: true, mutedUntil: notifier.unmute()?.mutedUntil ?? 0 });
        const minutes = Number(body.minutes ?? 60);
        if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) return json({ error: 'invalid request' }, 400);
        return json({ ok: true, desktop: true, mutedUntil: notifier.muteFor(minutes)?.mutedUntil ?? null });
      }),
    },
  ];
}

export function apply(ctx, config = {}) {
  const daemon = resolveDaemonConfig(config);
  ctx.inject(['connection'], (connectionCtx) => {
    const routes = createRoutes(daemon, { getNotifier: () => connectionCtx.get('weatherpingNotifier') });
    for (const route of routes) {
      connectionCtx.effect(() => connectionCtx.connection.fetch.register(route), `weatherping: ${route.path}`);
    }
  });
}
