/**
 * 在 DSH 进程内拥有 WeatherPing daemon：DSH 启动即启动，DSH 关闭或本插件卸载即关闭，
 * 不留任何后台进程。
 *
 * 这里只依赖 `@weatherping/server`。DSH 自带包（例如 dsh-mcp-client）无法从 bundle 路径解析，
 * 所以 MCP 客户端仍由 cordis.patch.yml 里的纯配置行挂载；那一行通过 `inject` 等待本插件提供的
 * `weatherpingRuntime` 服务，再从该服务读取地址与鉴权头，因此连到的一定是这里拉起的 daemon。
 */
import { ensureWeatherPingServer } from '@weatherping/server';

export const name = 'weatherping-daemon';

const describe = (error) => (error instanceof Error ? error.message : String(error));

/** 暴露给同 bundle 其它行的连接事实；不暴露 token 明文，只给可直接使用的请求头。 */
function runtimeFacts(runtime) {
  return {
    baseUrl: runtime.baseUrl,
    mcpUrl: runtime.mcpUrl,
    notificationsUrl: runtime.notificationsUrl,
    stateUrl: runtime.stateUrl,
    healthUrl: runtime.healthUrl,
    owned: runtime.owned,
    headers: runtime.token ? { Authorization: `Bearer ${runtime.token}` } : {},
  };
}

export async function apply(ctx, config = {}) {
  const token = typeof config.token === 'string' && config.token ? config.token : undefined;
  // 可选透传给 ensureWeatherPingServer；未传时各项均为 undefined，保持零配置默认行为
  const serverOptions = {
    host: config.host,
    port: config.port,
    dataDir: config.dataDir,
    config: config.config,
    mcpUrl: config.mcpUrl,
  };
  // 日志只是尽力而为：未声明 inject 时访问 ctx.logger 可能抛错，不能因此产生未处理拒绝
  const log = (level, message) => {
    try { ctx.logger?.[level]?.(message); } catch { /* logger 不可用 */ }
  };

  let runtime;
  let starting;
  let disposed = false;

  ctx.effect(() => () => {
    disposed = true;
    // 仍在启动时先等它起来再关；返回 Promise 让 Cordis 等 daemon.stop() 释放端口后再继续卸载/热重载
    // 关闭失败只记日志，不能让插件卸载失败
    return Promise.resolve(runtime ?? starting)
      .then((ready) => ready.close(), () => undefined)
      .catch((error) => log('warn', `WeatherPing daemon 关闭失败：${describe(error)}`));
  }, 'weatherping: in-process daemon');

  // await ensureWeatherPingServer
  try {
    starting = ensureWeatherPingServer({ token, ...serverOptions, env: process.env });
    const rt = await starting;
    if (disposed) return;
    runtime = rt;
    ctx.provide("weatherpingRuntime", runtimeFacts(rt));
  } catch(e) {
    // 启动失败时不提供服务：MCP 客户端行保持未激活，notifier / UI 会继续重试
    log('error', `WeatherPing daemon 启动失败：${describe(e)}`);
    // 抛出 error，让 fiber 正确进入 FAILED 状态，并揭露真实错误信息
    // 冷启动时 weatherping-daemon 不在 requiredStartupEntityIds 中，不会阻塞DSH启动流程
    throw e;
  }
}
