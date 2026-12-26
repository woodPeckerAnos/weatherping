/**
 * 薄薄的一层服务启动层
 * 
*/
import mcpClient from '@deepseek-ai/dsh-mcp-client';
import { ensureWeatherPingServer } from '@weatherping/server';

export const name = "weatherping-mcp"

export function apply(ctx, config = {}) {
    // env 传入
    const env = process.env
    // token
    const token = config.token;

    ctx.effect(async () => {
        // 1. 服务探活
        // 统一封装，server 层会复用已经存在的mcp服务链接
        // 仅传入 env 和 token，不传入 mcpUrl
        // 因为 @weatherping/server 内部有从环境取默认值的逻辑，避免多处约定变量名
        const runtime = await ensureWeatherPingServer({ token, env });

        // 2. 服务端口就绪后，挂载 dsh-mcp-client;
        const clientFork = ctx.plugin(mcpClient, {
            serverName: "weatherping",
            transport: "streamable-http",
            url: runtime.mcpUrl,
            // JWT
            headers: runtime.token ? { Authorization: `Bearer ${runtime.token}` } : undefined,
            failOnStartupError: true,
            startupTimeoutMs: 10 * 1000,
        });

        // 3. 返回副作用清空，用于 dispose
        return async () => {
            await clientFork.dispose();
            await runtime.close();
        }
    })

}
