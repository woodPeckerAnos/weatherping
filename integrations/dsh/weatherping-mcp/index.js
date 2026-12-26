/**
 * 薄薄的一层服务启动层：确保 daemon 存在，然后把 DSH 的 MCP 客户端挂上去。
 *
 * Token 不在这里约定变量名：`config.token` 有值就用它，否则由
 * `@weatherping/server` 按自己的 ENV.mcpToken 从 process.env 读取。
 * 无论哪种，daemon 校验和下面的 Authorization 头用的是同一个 runtime.token。
 */
import mcpClient from '@deepseek-ai/dsh-mcp-client';
import { ensureWeatherPingServer } from '@weatherping/server';

export const name = 'weatherping-mcp';

const SERVER_NAME = 'weatherping';
const STARTUP_TIMEOUT_MS = 10_000;

export function apply(ctx, config = {}) {
  const token = typeof config.token === 'string' && config.token ? config.token : undefined;

  ctx.effect(async () => {
    // 1. 探活 / 必要时在进程内拉起 daemon。只传 env 和 token，不传 mcpUrl：
    //    地址由 server 层从环境变量或默认值推导，避免多处约定变量名。
    const runtime = await ensureWeatherPingServer({ token, env: process.env });

    // 2. 服务就绪后挂载 dsh-mcp-client；回环免鉴权时 runtime.token 为 undefined，不发 Authorization。
    const clientFork = ctx.plugin(mcpClient, {
      serverName: SERVER_NAME,
      transport: 'streamable-http',
      url: runtime.mcpUrl,
      ...(runtime.token ? { headers: { Authorization: `Bearer ${runtime.token}` } } : {}),
      failOnStartupError: true,
      startupTimeoutMs: STARTUP_TIMEOUT_MS,
    });

    // 3. 返回清理函数；复用外部 daemon 时 runtime.close() 是安全的 no-op。
    return async () => {
      await clientFork.dispose();
      await runtime.close();
    };
  });
}
