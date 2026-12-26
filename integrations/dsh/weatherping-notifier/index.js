import { randomUUID } from 'node:crypto';
import { NotificationBridge } from './lib/bridge.js';
import { DSH_SESSION_ENV, MCP_TOKEN_ENV, defaultNotificationsUrl } from './lib/config.js';

export const name = 'weatherping-notifier';

/** Host-only DSH bridge: desktop by default, explicit Agent delivery on request. */
export function apply(ctx, config = {}) {
  ctx.effect(() => {
    const sessionId = (typeof config.sessionId === 'string' ? config.sessionId : process.env[DSH_SESSION_ENV] ?? '').trim();
    const sessions = sessionId ? ctx.get('sessionController') : undefined;
    const tokenEnv = typeof config.tokenEnv === 'string' ? config.tokenEnv : MCP_TOKEN_ENV;
    const bridge = new NotificationBridge({
      endpoint: config.endpoint ?? defaultNotificationsUrl(),
      token: tokenEnv ? process.env[tokenEnv] : undefined,
      desktop: config.desktop,
      reconnectDelayMs: config.reconnectDelayMs,
      retryDelayMs: config.retryDelayMs,
    }, {
      logger: ctx.logger,
      ...(sessionId ? {
        sendSession: async (notification) => {
          if (!sessions) throw new Error('DSH sessionController is unavailable');
          await sessions.prompt({
            requestId: `weatherping-${randomUUID()}`,
            sessionId,
            mode: 'queue',
            content: [{
              type: 'text',
              text: `[WeatherPing 主动提醒]\n${notification.title}\n${notification.body}\n\n请直接把这条天气提醒转达给用户，不要调用工具或修改规则。`,
            }],
          });
        },
      } : {}),
    });
    ctx.provide('weatherpingNotifier', {
      muteFor: (minutes) => bridge.muteFor(minutes),
      unmute: () => bridge.unmute(),
      snapshot: () => ({ mutedUntil: bridge.mutedUntil }),
    });
    bridge.start();
    return () => bridge.stop();
  }, 'weatherping: notification event stream');
}
