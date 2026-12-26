import { createHash, timingSafeEqual } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { localDay } from "@weatherping/core";
import type { Clock } from "@weatherping/core";
import { WeatherPingScheduler } from "@weatherping/app";
import type { WeatherPingService } from "@weatherping/app";
import { wireWeatherPing } from "@weatherping/app/wiring";
import type { WiredService } from "@weatherping/app/wiring";
import type { WeatherUiSnapshot } from "@weatherping/app";
import type { LoadedConfig } from "./config.js";
import { createWeatherPingMcpServer } from "./mcp.js";

class SystemClock implements Clock { now(): Date { return new Date(); } }

class DailyLog {
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly directory: string, private readonly timeZone: () => string, private readonly clock: Clock) {}
  private path(): string { return join(this.directory, `log-${localDay(this.clock.now(), this.timeZone())}.log`); }
  write(message: string): void {
    const line = `${this.clock.now().toISOString()} ${message}\n`;
    this.queue = this.queue.then(async () => {
      await mkdir(this.directory, { recursive: true });
      await appendFile(this.path(), line, "utf8");
    }).catch(() => undefined);
  }
  async readToday(): Promise<string> {
    await this.queue;
    try { return await readFile(this.path(), "utf8"); } catch { return ""; }
  }
}

class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly limit: number) {}
  allow(id: string, now: Date): boolean {
    const current = this.windows.get(id);
    if (!current || now.getTime() - current.start >= 60_000) {
      this.windows.set(id, { start: now.getTime(), count: 1 });
      return true;
    }
    current.count += 1;
    return current.count <= this.limit;
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent) return;
  const body = JSON.stringify(value);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  response.end(body);
}

async function bodyJson(request: IncomingMessage, limit = 1_048_576): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limit) throw new RangeError("request body exceeds 1 MiB");
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown; }
  catch { throw new TypeError("request body must be valid JSON"); }
}

function bearerAllowed(request: IncomingMessage, token: string): boolean {
  // Scheme 大小写不敏感（RFC 7235），token 本身按原样比较。
  const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const expectedHash = createHash("sha256").update(token).digest();
  const suppliedHash = createHash("sha256").update(supplied).digest();
  return supplied.length > 0 && timingSafeEqual(expectedHash, suppliedHash);
}

function sendEvent(response: ServerResponse, event: string, data: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export interface DaemonOptions {
  readonly clock?: Clock;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher?: typeof fetch;
}

export class WeatherPingDaemon {
  private stopping = false;
  private stopPromise: Promise<void> | undefined;
  private readonly unsubscribers: (() => void)[] = [];

  private constructor(
    private readonly config: LoadedConfig,
    private readonly wired: WiredService,
    private readonly scheduler: WeatherPingScheduler,
    private readonly http: Server,
    private readonly clock: Clock,
    private readonly notificationStreams: Set<ServerResponse>
  ) {}

  static async start(config: LoadedConfig, options: DaemonOptions = {}): Promise<WeatherPingDaemon> {
    const clock = options.clock ?? new SystemClock();
    const env = options.env ?? process.env;
    let wired: WiredService;
    const log = new DailyLog(config.service.storage.dataDir, () => wired.service.location()?.timeZone ?? "UTC", clock);
    wired = await wireWeatherPing({
      config: config.service,
      env,
      clock,
      ...(options.fetcher ? { fetcher: options.fetcher } : {}),
      logger: (message) => log.write(message)
    });
    const scheduler = new WeatherPingScheduler(wired.service);
    const unsubscribeIngest: (() => void)[] = [];
    for (const ingest of wired.ingestSources.values()) {
      const unsubscribe = ingest.onIngest((result) => {
        result.diagnostics.forEach((diagnostic) => log.write(diagnostic));
        wired.service.recordSourcePayload(result.payload);
        if (result.wetTransition) scheduler.wake();
      });
      unsubscribeIngest.push(unsubscribe);
    }
    const limiter = new RateLimiter(config.server.ingestRatePerMinute);
    // Token 已在 loadConfig 解析（显式覆盖 > env[tokenEnv]），这里不再读环境变量。
    const mcpToken = config.server.token;
    const notificationStreams = new Set<ServerResponse>();

    const http = createServer(async (request, response) => {
      const daemon = daemonRef;
      try {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (url.pathname === "/healthz" && request.method === "GET") {
          sendJson(response, daemon.stopping ? 503 : 200, {
            ok: !daemon.stopping,
            uptimeSeconds: process.uptime(),
            ...wired.service.status()
          });
          return;
        }
        if (daemon.stopping) {
          sendJson(response, 503, { error: "shutting down" });
          return;
        }
        if (url.pathname === "/v1/state") {
          if (mcpToken && !bearerAllowed(request, mcpToken)) { sendJson(response, 401, { error: "unauthorized" }); return; }
          if (request.method !== "GET") { sendJson(response, 405, { error: "method not allowed" }); return; }
          sendJson(response, 200, wired.service.uiSnapshot());
          return;
        }
        if (url.pathname === "/v1/notifications/stream") {
          if (request.method !== "GET") {
            sendJson(response, 405, { error: "method not allowed" });
            return;
          }
          if (mcpToken && !bearerAllowed(request, mcpToken)) { sendJson(response, 401, { error: "unauthorized" }); return; }
          request.setTimeout(0);
          response.setTimeout(0);
          response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-store",
            connection: "keep-alive",
            "x-accel-buffering": "no"
          });
          response.write("retry: 2000\n\n");
          notificationStreams.add(response);
          const pending: { event: string; data: unknown }[] = [];
          let ready = false;
          const unsubscribe = wired.service.onNotification((notification) => {
            if (ready) sendEvent(response, "notification", notification);
            else pending.push({ event: "notification", data: notification });
          });
          const unsubscribeUi = wired.service.onUiChange((snapshot: WeatherUiSnapshot) => {
            if (ready) sendEvent(response, "weather_snapshot", snapshot);
            else pending.push({ event: "weather_snapshot", data: snapshot });
          });
          sendEvent(response, "ready", { recentNotifications: wired.service.notificationHistory() });
          sendEvent(response, "weather_snapshot", wired.service.uiSnapshot());
          ready = true;
          pending.forEach(({ event, data }) => sendEvent(response, event, data));
          const heartbeat = setInterval(() => {
            if (!response.writableEnded && !response.destroyed) response.write(": keep-alive\n\n");
          }, 20_000);
          heartbeat.unref();
          const cleanup = (): void => {
            clearInterval(heartbeat);
            unsubscribe();
            unsubscribeUi();
            notificationStreams.delete(response);
          };
          response.once("close", cleanup);
          return;
        }
        const ingestMatch = /^\/v1\/ingest\/([a-zA-Z0-9_-]+)$/.exec(url.pathname);
        if (ingestMatch && request.method === "POST") {
          const sourceId = ingestMatch[1]!;
          const source = wired.ingestSources.get(sourceId);
          if (!source) { sendJson(response, 404, { error: "unknown ingest source" }); return; }
          const tokenEnv = source.config.tokenEnv;
          const token = tokenEnv ? env[tokenEnv] : undefined;
          if (!token || !bearerAllowed(request, token)) { sendJson(response, 401, { error: "unauthorized" }); return; }
          if (!limiter.allow(sourceId, clock.now())) { sendJson(response, 429, { error: "source rate limit exceeded" }); return; }
          const result = source.ingest(await bodyJson(request), clock.now());
          sendJson(response, 200, { ok: true, wetTransition: result.wetTransition ?? null, payload: result.payload });
          return;
        }
        if (url.pathname === "/mcp") {
          if (mcpToken && !bearerAllowed(request, mcpToken)) { sendJson(response, 401, { error: "unauthorized" }); return; }
          if (request.method !== "POST") {
            sendJson(response, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
            return;
          }
          const body = await bodyJson(request);
          const mcp = createWeatherPingMcpServer(wired.service, config, () => log.readToday(), {
            wake: () => scheduler.wake(0)
          });
          const transport = new StreamableHTTPServerTransport({
            // SDK v1 uses an explicitly undefined generator for stateless mode;
            // the cast reconciles that runtime contract with exactOptionalPropertyTypes.
            sessionIdGenerator: undefined as unknown as () => string,
            enableJsonResponse: true
          });
          response.on("close", () => { void mcp.close(); });
          try {
            await mcp.connect(transport);
            await transport.handleRequest(request, response, body);
          } catch (error) {
            log.write(`MCP: ${error instanceof Error ? error.message : String(error)}`);
            if (!response.headersSent) sendJson(response, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
          }
          return;
        }
        sendJson(response, 404, { error: "not found" });
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    });
    const daemonRef = new WeatherPingDaemon(config, wired, scheduler, http, clock, notificationStreams);
    daemonRef.unsubscribers.push(...unsubscribeIngest);
    await new Promise<void>((resolveListen, reject) => {
      http.once("error", reject);
      http.listen(config.server.port, config.server.host, () => {
        http.off("error", reject);
        resolveListen();
      });
    });
    scheduler.start();
    return daemonRef;
  }

  get service(): WeatherPingService { return this.wired.service; }
  address(): AddressInfo { return this.http.address() as AddressInfo; }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.wired.service.beginDispose();
    for (const response of this.notificationStreams) response.end();
    const drained = this.scheduler.stop();
    const closed = new Promise<void>((resolveClose) => {
      this.http.close(() => resolveClose());
      this.http.closeIdleConnections();
    });
    this.stopPromise = Promise.all([drained, closed]).then(() => {
      this.unsubscribers.forEach((unsubscribe) => unsubscribe());
    });
    return this.stopPromise;
  }
}
