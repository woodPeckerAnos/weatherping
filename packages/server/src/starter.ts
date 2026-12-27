/**
 * 启动统一入口
 *
 * Token 只有一个真源：resolveConfig() 里 loadConfig 解析出的 config.server.token
 * （显式 args.token > env[server.tokenEnv]，变量名见 env.ts）。
 * daemon 用它做 Bearer 校验，runtime.token 用它发请求头，两边永远是同一个值。
 */
import { wireWeatherPing } from "@weatherping/app/wiring";
import { loadConfig } from "./config.js";
import type { LoadedConfig } from "./config.js";
import { WeatherPingDaemon } from "./daemon.js";
import { ENV } from "./env.js";
import { startStdioProxy } from "./stdio-proxy.js";

export interface Args {
  config?: string;
  host?: string;
  port?: number;
  /** 允许直接传完整 MCP URL（如 ENV.mcpUrl），自动推导 host/port/baseUrl */
  mcpUrl?: string;
  dataDir?: string;
  /** 显式 Bearer Token；不传则回退到 env[server.tokenEnv] */
  token?: string;
  env?: NodeJS.ProcessEnv;
}

export interface EnsureArgs extends Args {
     /** 探活超时，默认 1000ms */
    probeTimeoutMs?: number;
}

export interface WeatherPingRuntime {
    /** 归一化后的本机基础地址，如 http://127.0.0.1:8790 */
    readonly baseUrl: string;
    /** Streamable HTTP MCP 端点 */
    readonly mcpUrl: string;
    /** SSE 通知与状态流端点 */
    readonly notificationsUrl: string;
    /** 只读 UI 快照端点 */
    readonly stateUrl: string;
    /** 健康检查端点 */
    readonly healthUrl: string;
    /** 实际生效的 Bearer Token（本机回环免鉴权时为 undefined） */
    readonly token?: string;
    /** true = 本次调用在进程内拉起；false = 探活复用了外部已有 daemon */
    readonly owned: boolean;
    /** 仅 owned === true 时存在，方便同进程测试或进阶扩展直接访问 */
    readonly daemon?: WeatherPingDaemon;
    /** 幂等优雅停机；owned === false 时为安全 no-op */
    close(opts?: { timeoutMs?: number }): Promise<void>;
}

/*
    连接已有 daemon
    新建一个 proxy 承接，仅返回对 proxy 的close
*/
export async function connectWeatherPingServer(args: Args) {
    const config = await resolveConfig(args);
    const env = args.env ?? process.env;
    const url = args.mcpUrl ?? env[ENV.mcpUrl]
        ?? buildEndPoint(`http://${toClientHost(config.server.host)}:${config.server.port}`).mcpUrl;
    // 直接返回promise即可，由调用方决定何时 close
    return startStdioProxy(url, config.server.token);
}

/* 
    开启一个 WeatherPing daemon
    返回运行时句柄
*/
export async function startWeatherPingServer(args: Args = {}): Promise<WeatherPingRuntime> {
    // build config（token 在这里解析）
    const config = await resolveConfig(args);

    return startDaemonWithConfig(config, args.env ?? process.env);
}

async function startDaemonWithConfig(
    config: LoadedConfig,
    env: Readonly<Record<string, string | undefined>>
): Promise<WeatherPingRuntime> {
    // start daemon：必须传完整 env，其余 source / webhook / ingest 的 token 仍从 env 读取
    const daemon = await WeatherPingDaemon.start(config, { env });

    // daemon address
    const addr = daemon.address();
    const baseUrl = toClientHost(addr.address);
    // build endpoint
    const endPoint = buildEndPoint(`http://${baseUrl}:${addr.port}`);

    // 创建优雅关停 daemon 的方法
    let closing: Promise<void>|null = null;
    const close: WeatherPingRuntime["close"] = ({ timeoutMs = 5 * 1000 } = {}) => {
        // 同步方法，可以多次调用，缓存一下 关停 promise，存在就返回关停promise
        if (closing) return closing;
        // 真实关闭
        closing = new Promise<void>((resolve, reject) => {
            // 超时失败
            const timer = setTimeout(() => {
                reject(new Error(`WeatherPing graceful shutdown timed out after ${timeoutMs}ms`));
                // release the closing
                closing = null;
            }, timeoutMs)
            /*
                Node.js 的事件循环会追踪所有活跃句柄（handle）：TCP server、socket、定时器、文件 watcher……
                只要至少有一个 ref 状态的句柄存在，事件循环就不会停，进程就不会退出。
                这就是为什么一个 http.createServer().listen() 能让进程一直活着。

                setTimeout 返回的 Timeout 对象默认就是 ref 状态。也就是说：
                只要这个 timer 还没到期、还没被 clearTimeout，即使其他所有东西都结束了，Node 进程也会被它硬生生拖住，直到 timeoutMs 之后才退出。

                假如说 daemon 200ms 就关停了，那这个优雅关停的 5000ms 反而会一直持续到结束，拖累真正整个关停的耗时

                所以 timer.unref 必不可少！

                .unref() 把句柄标记为不参与维持事件循环活跃。含义是：
                1. timer 到期且进程还活着 → 回调照常执行（reject 依然会触发）
                2. 进程想退出时 → 这个 timer 不算数，不会拖住退出
                3. 事件循环空转判断时 → 忽略它
                对称操作是 timer.ref()，把它重新加回"维持活跃"的集合。
            */
            timer.unref();

            // 真实关停 daemon
            // void 表示这个 promise 的结果无人在意，不设置reject也不会发生错误。
            void daemon.stop().then(
                () => {
                    clearTimeout(timer);
                    resolve();
                },
                (err) => {
                    clearTimeout(timer);
                    reject(err);
                    // release the closing
                    closing = null;
                }
            )
        })

        return closing
    }

    let runtime: WeatherPingRuntime = {
        ...endPoint,
        owned: true,
        daemon,
        close,
    };

    // 同时解决 readonly 和 ? 严格模式，创建一个新对象
    if (config.server.token) {
        runtime = {
            ...runtime,
            token: config.server.token
        };
    }

    return runtime;
}

/* 
    进行一次服务试算
*/
export async function evaluateWeatherPingServer(args: Args) {
    // build config
    const config = await resolveConfig(args);

    const wired = await wireWeatherPing({ config: config.service, env: args.env ?? process.env });
    try {
        const result = await wired.service.evaluate()
        return result;
    } finally {
        await wired.service.dispose();
    }
}

/* 
    立即执行一轮完整的评估和播报
*/
export async function tickWeatherPingServer(args: Args) {
    // build config
    const config = await resolveConfig(args);

    const wired = await wireWeatherPing({ config: config.service, env: args.env ?? process.env });
    try {
        const result = await wired.service.tick();
        return result;
    } finally {
        await wired.service.dispose();
    }
}

/* 
    确保获得一个 WeatherPing daemon 句柄
    假如已有启动的服务，则返回该服务的运行时副本，该副本仅有连接能力，没有控制能力
    假如没有已启动的服务，则创建服务，随后返回该服务的运行时句柄

    * 无论如何都能确保服务存在
*/
export async function ensureWeatherPingServer(ensureArgs: EnsureArgs = {}): Promise<WeatherPingRuntime> {
    // 准备参数
    const env = ensureArgs.env ?? process.env;

    // 1. 只有在显式传了 mcpUrl，或未传 opts.host/port 但环境里有 ENV.mcpUrl 时才解析 URL
    const hasExplicitHostPort = ensureArgs.host !== undefined || ensureArgs.port !== undefined;
    const rawMcpUrl = ensureArgs.mcpUrl ?? (!hasExplicitHostPort ? env[ENV.mcpUrl] : undefined);
    const probeTimeoutMs = ensureArgs.probeTimeoutMs ?? 1000;

    let targetArgs: Args = ensureArgs;
    let localProbeBaseUrl: string | undefined;

    // 显式传入了已有 mcp 链接
    if (rawMcpUrl) {
        // 解析链接
        const url = new URL(rawMcpUrl);
        const baseUrl = mcpBaseUrlFromUrl(url);

        // 远程服务
        // 只要目标连接是远程的，不管探活是否成功，都不启动本机服务
        // 因为这种情况下探活成功影响因素非常多，且难以控制
        // 直接启动本机服务取代远程服务，明显违背UX
        if (!isClientLocal(url.hostname)) {
            // 远程 daemon 不读本机 YAML，token 只按默认变量名解析
            const token = ensureArgs.token ?? env[ENV.mcpToken];
            const endPoint = buildEndPoint(baseUrl);
            if (await isDaemonAlive(endPoint.healthUrl, probeTimeoutMs)) {
                // 远程服务存活，直接返回运行时副本，不可控制服务关闭
                return {
                    ...endPoint,
                    ...(token ? { token } : {}),
                    owned: false,
                    close: async() => {},
                };
            }
            // 探活失败，直接不继续ensure，抛出错误提示，避免误导用户
            throw new Error(`External WeatherPing server unreachable at ${endPoint.healthUrl}`);
        }

        // 本机回环服务
        // 已有 mcp，目标链接指向已有 mcp
        // 不再对生效 arg 的创建参数
        // 直接覆盖 targetHost 和 targetPort
        // 走后面的统一流程；探活保留 URL 中的路径前缀以便复用反向代理后的已有 daemon
        targetArgs = {
            ...ensureArgs,
            host: url.hostname,
            // 如果指定了端口，通过 mcp 的指定端口
            // 没有端口，http 默认是 80，https 默认是 443 端口
            port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        };
        localProbeBaseUrl = baseUrl;
    }

    // 流转到此处的 target 信息，都是本机的
    // 0. 只解析一次 config, 和 start、connect 等方法的目标配置一致
    const config = await resolveConfig(targetArgs);
    const { host, port, token } = config.server;

    const endPoint = localProbeBaseUrl !== undefined
        ? buildEndPoint(localProbeBaseUrl)
        : buildEndPoint(`http://${toClientHost(host)}:${port}`);

    // 1. port === 0 是表示随机分配可用端口
    // 所以这里探活需要过滤掉 port === 0 的情况
    if (port > 0 && (await isDaemonAlive(endPoint.healthUrl, probeTimeoutMs))) {
        // 存在目标服务，直接返回副本 runtime
        return {
            ...endPoint,
            ...(token ? { token } : {}),
            owned: false,
            close: async() => {},
        }
    }
    
    // 2. 新建一个服务
    return startDaemonWithConfig(config, env);
};


/* ---------------- Helpers Under Here -------------------- */

async function resolveConfig(args: Args) {
    const {
        host,
        port,
        dataDir,
        token
    } = args;

    return loadConfig(args.config, args.env ?? process.env, {
        ...(dataDir ? { dataDir: dataDir } : {}),
        ...(host ? { host } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(token ? { token } : {})
    });
}

function toClientHost(bindAddress: string) {
    if (bindAddress === '0.0.0.0' || bindAddress === '::') return "127.0.0.1";
    return bindAddress.includes(":") && !bindAddress.startsWith("[")
        ? `[${bindAddress}]`
        : bindAddress
}

function buildEndPoint(baseUrl: string) {
    const normalized = baseUrl.replace(/\/+$/, "");
    return {
        baseUrl: normalized,
        mcpUrl: `${normalized}/mcp`,
        notificationsUrl: `${normalized}/v1/notifications/stream`,
        stateUrl: `${normalized}/v1/state`,
        healthUrl: `${normalized}/healthz`,
    };
}

/** 从 MCP URL 推导服务 base URL：去掉末尾斜杠与末尾 /mcp，保留路径前缀。 */
function mcpBaseUrlFromUrl(url: URL): string {
    const pathname = url.pathname
        .replace(/\/+$/, "")
        .replace(/\/mcp$/, "")
        .replace(/\/+$/, "");
    return pathname ? `${url.origin}${pathname}` : url.origin;
}

async function isDaemonAlive(healthUrl: string, probeTimeoutMs: number): Promise<boolean> {
    try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(probeTimeoutMs) });
        if (!res.ok) return false;
        const body: unknown = await res.json();
        if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
        const health = body as Record<string, unknown>;
        return health.ok === true
            && typeof health.uptimeSeconds === "number"
            && typeof health.ticking === "boolean"
            && Array.isArray(health.sources);
    } catch {
        return false;
    }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
function isClientLocal(hostname: string) {
    return LOOPBACK_HOSTS.has(hostname)
}
