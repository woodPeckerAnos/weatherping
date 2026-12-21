import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
    server.closeAllConnections();
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error("timed out waiting for condition");
}

function toolJson(result: unknown): any {
  const content = (result as { content: { type: string; text?: string }[] }).content;
  return JSON.parse(content.find((part) => part.type === "text")?.text ?? "null");
}

test("real daemon, ingest wake, MCP, clear-hold notify and SIGTERM shutdown", { timeout: 20_000 }, async (context) => {
  let weatherCalls = 0;
  const webhookBodies: { ruleId: string; level: string }[] = [];
  const weather = createServer((request, response) => {
    weatherCalls += 1;
    assert.match(request.url ?? "", /unit=metric%3Av2/);
    const now = Math.floor(Date.now() / 1000);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      status: "ok", unit: "metric:v2", server_time: now,
      result: {
        realtime: { temperature: 22, precipitation: { local: { intensity: 0 } }, wind: { speed: 2, direction: 180 } },
        minutely: { precipitation_2h: Array(60).fill(0), probability: [] },
        alert: { content: [] }
      }
    }));
  });
  const webhook = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    webhookBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    response.writeHead(200).end("{}");
  });
  const weatherPort = await listen(weather);
  const webhookPort = await listen(webhook);
  context.after(async () => Promise.all([close(weather), close(webhook)]));

  const directory = await mkdtemp(join(tmpdir(), "weatherping-e2e-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const port = await freePort();
  const rule = {
    id: "dog-window", name: "遛狗窗口", enabled: true, match: "all", forMinutes: 5, horizonMinutes: 10,
    clearHoldMinutes: 0.05,
    clauses: [{ kind: "metric", variable: "precipitation_rate", op: "lte", value: 0 }],
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 0 }
  };
  const config = `location: { latitude: 31.2, longitude: 121.5, timeZone: Asia/Shanghai }\nstorage: { dataDir: ./data }\nscheduler: { pollSeconds: 1, idlePollSeconds: 300 }\nsources:\n  - { id: home-rain, enabled: true, type: http-ingest, kind: device, role: observation, priority: 1, provides: [is_precipitating], staleAfterMinutes: 15, tokenEnv: E2E_RAIN_TOKEN, trustServerClock: true }\n  - { id: cloud, enabled: true, type: caiyun, kind: api, role: forecast, priority: 2, provides: [precipitation_rate], staleAfterMinutes: 15, tokenEnv: E2E_CLOUD_TOKEN, options: { baseUrl: 'http://127.0.0.1:${weatherPort}/v2.6', timeoutMs: 1000 } }\nnotify:\n  webhooks:\n    - { id: mock, url: 'http://127.0.0.1:${webhookPort}/hook', timeoutMs: 1000 }\nserver: { host: 127.0.0.1, port: ${port}, tokenEnv: E2E_MCP_TOKEN, ingestRatePerMinute: 60 }\n`;
  const configPath = join(directory, "config.yaml");
  await writeFile(configPath, config, "utf8");

  let child: ChildProcess | undefined;
  let stderr = "";
  const env = { ...process.env, E2E_RAIN_TOKEN: "rain-secret", E2E_CLOUD_TOKEN: "cloud-secret", E2E_MCP_TOKEN: "mcp-secret" };
  child = spawn(process.execPath, [join(ROOT, "packages/server/dist/cli.js"), "serve", "--config", configPath], {
    cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  context.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    if (child?.exitCode !== null) throw new Error(`server exited early: ${stderr}`);
    try { return (await fetch(`${baseUrl}/healthz`)).ok; } catch { return false; }
  });
  await waitFor(async () => {
    const health = await (await fetch(`${baseUrl}/healthz`)).json() as { lastTickAt: string | null };
    return health.lastTickAt !== null;
  });
  const tickBeforeWet = await (await fetch(`${baseUrl}/healthz`)).json() as { lastTickAt: string };
  const notificationsBeforeWet = webhookBodies.length;

  const ingest = async (wet: number): Promise<void> => {
    const response = await fetch(`${baseUrl}/v1/ingest/home-rain`, {
      method: "POST",
      headers: { authorization: "Bearer rain-secret", "content-type": "application/json" },
      body: JSON.stringify({ is_precipitating: wet })
    });
    assert.equal(response.status, 200, await response.text());
  };
  await ingest(1);
  await waitFor(async () => {
    const health = await (await fetch(`${baseUrl}/healthz`)).json() as { lastTickAt: string };
    return health.lastTickAt !== tickBeforeWet.lastTickAt;
  });
  assert.equal(webhookBodies.length, notificationsBeforeWet);

  const client = new Client({ name: "weatherping-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: "Bearer mcp-secret" } }
  }));
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 10);
  const status = toolJson(await client.callTool({ name: "weatherping_status", arguments: {} }));
  assert.equal(status.disposed, false);
  const upsert = toolJson(await client.callTool({ name: "weatherping_rule_upsert", arguments: rule }));
  assert.equal(upsert.ok, true);
  const evaluation = toolJson(await client.callTool({ name: "weatherping_evaluate", arguments: { ruleId: "dog-window" } }));
  assert.equal(evaluation[0].windows.length, 0);
  const wetTick = toolJson(await client.callTool({ name: "weatherping_tick", arguments: {} }));
  assert.deepEqual(wetTick.notified, []);
  const configResource = await client.readResource({ uri: "weatherping://config" });
  const firstContent = configResource.contents[0];
  const redacted = firstContent && "text" in firstContent ? firstContent.text : "";
  assert.ok(!redacted.includes("rain-secret") && !redacted.includes("mcp-secret") && !redacted.includes("cloud-secret"));
  assert.ok(redacted.includes("***"));

  const proxyClient = new Client({ name: "weatherping-stdio-e2e", version: "1.0.0" });
  await proxyClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "packages/server/dist/cli.js"), "stdio-proxy", "--url", `${baseUrl}/mcp`],
    env: { WEATHERPING_MCP_TOKEN: "mcp-secret" },
    stderr: "pipe"
  }));
  assert.equal((await proxyClient.listTools()).tools.length, 10);
  await proxyClient.close();

  const deniedStream = await fetch(`${baseUrl}/v1/notifications/stream`);
  assert.equal(deniedStream.status, 401);
  await deniedStream.text();
  const deniedState = await fetch(`${baseUrl}/v1/state`);
  assert.equal(deniedState.status, 401);
  await deniedState.text();
  const uiState: any = await (await fetch(`${baseUrl}/v1/state`, {
    headers: { authorization: "Bearer mcp-secret" }
  })).json();
  assert.equal(uiState.configured, true);
  assert.equal(uiState.activeRules[0].id, "dog-window");
  assert.equal(uiState.condition.orbState, "rain-light");
  // Browsers reach this daemon only through the DSH Host's same-origin routes.
  const browserOrigin = await fetch(`${baseUrl}/v1/state`, {
    headers: { authorization: "Bearer mcp-secret", origin: "http://127.0.0.1:60927" }
  });
  assert.equal(browserOrigin.headers.get("access-control-allow-origin"), null);
  await browserOrigin.text();
  const streamAbort = new AbortController();
  const streamResponse = await fetch(`${baseUrl}/v1/notifications/stream`, {
    headers: { authorization: "Bearer mcp-secret" }, signal: streamAbort.signal
  });
  assert.equal(streamResponse.status, 200);
  assert.match(streamResponse.headers.get("content-type") ?? "", /text\/event-stream/);
  let streamText = "";
  const streaming = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of streamResponse.body!) streamText += decoder.decode(chunk, { stream: true });
  })();
  context.after(async () => {
    streamAbort.abort();
    await streaming.catch(() => undefined);
  });
  await waitFor(() => streamText.includes("event: ready") && streamText.includes("event: weather_snapshot"));

  await ingest(0);
  await waitFor(() => streamText.includes('"clearingHold":true'));
  await sleep(150);
  assert.equal(webhookBodies.length, notificationsBeforeWet);
  await sleep(3100);
  const dryTick = toolJson(await client.callTool({ name: "weatherping_tick", arguments: {} }));
  // The scheduler may have completed the 3-second hold before this explicit
  // tick; in that case the tick must be a no-op rather than a duplicate.
  assert.ok(dryTick.notified.length === 0 ||
    (dryTick.notified.length === 1 && dryTick.notified[0] === "dog-window"));
  await waitFor(() => webhookBodies.length === notificationsBeforeWet + 1);
  assert.equal(webhookBodies.length, notificationsBeforeWet + 1);
  assert.equal(webhookBodies.at(-1)?.ruleId, "dog-window");
  assert.equal(webhookBodies.at(-1)?.level, "met");
  await waitFor(() => streamText.includes("event: notification") && streamText.includes('"ruleId":"dog-window"'));
  await client.close();

  const startedStop = Date.now();
  child.kill("SIGTERM");
  const exit = await Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))),
    sleep(5000).then(() => null)
  ]);
  assert.ok(exit, `server did not stop: ${stderr}`);
  assert.equal(exit.code, 0, stderr);
  assert.equal(exit.signal, null);
  assert.ok(Date.now() - startedStop < 5000);
  await streaming;
});
