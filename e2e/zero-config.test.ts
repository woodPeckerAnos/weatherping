import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages/server/dist/cli.js");
const MOCK = fileURLToPath(new URL("./mock-open-meteo.mjs", import.meta.url));
const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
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

function resourceJson(result: unknown): any {
  const content = (result as { contents: { text?: string }[] }).contents[0];
  return JSON.parse(content?.text ?? "null");
}

async function connect(port: number): Promise<Client> {
  const client = new Client({ name: "weatherping-zero-config-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  return client;
}

test("zero-config real MCP flow survives a full daemon restart", { timeout: 30_000 }, async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), "weatherping-zero-e2e-"));
  const port = await freePort();
  let child: ChildProcess | undefined;
  let client: Client | undefined;
  let stderr = "";
  const env = {
    ...process.env,
    WEATHERPING_DATA_DIR: dataDir,
    WEATHERPING_HOST: "127.0.0.1",
    WEATHERPING_PORT: String(port),
    WEATHERPING_MCP_TOKEN: "",
    WEATHERPING_CAIYUN_TOKEN: "",
    WEATHERPING_HOME_RAIN_TOKEN: "",
    WEATHERPING_WEBHOOK_URL: "",
    WEATHERPING_WEBHOOK_TOKEN: ""
  };
  const start = async (): Promise<void> => {
    stderr = "";
    child = spawn(process.execPath, ["--import", MOCK, CLI, "serve"], {
      cwd: dataDir, env, stdio: ["ignore", "pipe", "pipe"]
    });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    await waitFor(async () => {
      if (child?.exitCode !== null || child?.signalCode !== null) throw new Error(`server exited early: ${stderr}`);
      try { return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { return false; }
    });
  };
  const stop = async (): Promise<void> => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopping = child;
    const exited = new Promise<void>((resolve) => stopping.once("exit", () => resolve()));
    stopping.kill("SIGTERM");
    await Promise.race([exited, sleep(5000).then(() => { throw new Error(`server did not stop: ${stderr}`); })]);
    child = undefined;
  };
  context.after(async () => {
    await client?.close().catch(() => undefined);
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await rm(dataDir, { recursive: true, force: true });
  });

  await start();
  const initialUi = await (await fetch(`http://127.0.0.1:${port}/v1/state`)).json();
  assert.deepEqual(initialUi, {
    configured: false, stale: false, sourcePrimary: "none", sourceLabel: "暂无数据",
    condition: { orbState: "standby", label: "待配置" }, activeRules: []
  });
  client = await connect(port);
  assert.equal((await client.listTools()).tools.length, 10);
  const location = toolJson(await client.callTool({
    name: "weatherping_set_location",
    arguments: { name: "零配置小屋", latitude: 31.2304, longitude: 121.4737, timeZone: "Asia/Shanghai" }
  }));
  assert.equal(location.ok, true);
  const created = toolJson(await client.callTool({
    name: "weatherping_rule_upsert",
    arguments: { name: "高温演示", clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 25 }] }
  }));
  assert.equal(created.ok, true);
  assert.equal(created.trial.assessment, true);
  assert.equal(created.rule.broadcast.confirmTicks, 2);
  const id = created.rule.id as string;

  const patched = toolJson(await client.callTool({
    name: "weatherping_rule_patch",
    arguments: {
      id,
      patch: {
        clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 26 }],
        broadcast: { activeHours: { start: "00:00", end: "00:00" }, cooldownMinutes: 30 }
      }
    }
  }));
  assert.equal(patched.rule.clauses[0].value, 26);
  assert.equal(patched.rule.broadcast.activeHours.end, "00:00");
  assert.equal(patched.rule.broadcast.confirmTicks, 2);
  assert.equal(patched.trial.assessment, true);
  assert.equal(toolJson(await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: false } })).rule.enabled, false);
  assert.equal(toolJson(await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: true } })).rule.enabled, true);
  const evaluation = toolJson(await client.callTool({ name: "weatherping_evaluate", arguments: { ruleId: id } }));
  assert.equal(evaluation[0].assessment, true);
  await client.callTool({ name: "weatherping_tick", arguments: {} });
  await waitFor(async () => {
    const status = toolJson(await client!.callTool({ name: "weatherping_status", arguments: {} }));
    return status.recentNotifications.some((message: { ruleId: string }) => message.ruleId === id);
  });

  const before = resourceJson(await client.readResource({ uri: "weatherping://state" }));
  assert.equal(before.location.name, "零配置小屋");
  assert.equal(before.rules[id].clauses[0].value, 26);
  assert.ok(before.ruleStates[id].lastNotifiedAt);
  const disk = JSON.parse(await readFile(join(dataDir, "snapshot.json"), "utf8"));
  assert.equal(disk.rules[id].broadcast.cooldownMinutes, 30);
  assert.equal(disk.ruleStates[id].phase, "firing");
  await client.close();
  client = undefined;
  await stop();

  await start();
  client = await connect(port);
  const restoredStatus = toolJson(await client.callTool({ name: "weatherping_status", arguments: {} }));
  assert.equal(restoredStatus.location.name, "零配置小屋");
  assert.equal(restoredStatus.ruleSummary.total, 1);
  const rules = toolJson(await client.callTool({ name: "weatherping_rules_list", arguments: {} }));
  assert.equal(rules.length, 1);
  assert.equal(rules[0].id, id);
  assert.equal(rules[0].clauses[0].value, 26);
  assert.equal(rules[0].broadcast.activeHours.start, "00:00");
  const restored = resourceJson(await client.readResource({ uri: "weatherping://state" }));
  assert.equal(restored.ruleStates[id].phase, "firing");
  assert.equal(restored.ruleStates[id].lastNotifiedAt, before.ruleStates[id].lastNotifiedAt);
  assert.deepEqual(restored.ruleStates[id].notifiedWindowKeys, before.ruleStates[id].notifiedWindowKeys);
  assert.equal(restored.rules[id].broadcast.cooldownMinutes, 30);
});
