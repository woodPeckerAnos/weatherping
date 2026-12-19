#!/usr/bin/env node
import { wireWeatherPing } from "@weatherping/app/wiring";
import { loadConfig } from "./config.js";
import { WeatherPingDaemon } from "./daemon.js";
import { startStdioProxy } from "./stdio-proxy.js";

function argument(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "stdio-proxy") {
    const url = argument(args, "--url") ?? "http://127.0.0.1:8787/mcp";
    const token = process.env.WEATHERPING_MCP_TOKEN;
    const proxy = await startStdioProxy(url, token);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => { void proxy.close().finally(resolve); });
      process.once("SIGTERM", () => { void proxy.close().finally(resolve); });
    });
    return;
  }
  const path = argument(args, "--config");
  if (!command || !["serve", "evaluate", "tick"].includes(command)) {
    throw new TypeError("Usage: weatherping <serve|evaluate|tick> [--config <path>] [--data-dir <path>] [--host <host>] [--port <port>] | stdio-proxy --url <url>");
  }
  const portText = argument(args, "--port");
  const config = await loadConfig(path, process.env, {
    ...(argument(args, "--data-dir") ? { dataDir: argument(args, "--data-dir")! } : {}),
    ...(argument(args, "--host") ? { host: argument(args, "--host")! } : {}),
    ...(portText !== undefined ? { port: Number(portText) } : {})
  });
  if (command === "serve") {
    const daemon = await WeatherPingDaemon.start(config);
    const address = daemon.address();
    console.log(JSON.stringify({ event: "ready", url: `http://${address.address}:${address.port}`, mcp: `http://${address.address}:${address.port}/mcp` }));
    await new Promise<void>((resolve) => {
      const shutdown = (signal: string): void => {
        console.error(`WeatherPing received ${signal}; draining tick and HTTP requests.`);
        const timeout = setTimeout(() => {
          console.error("WeatherPing graceful shutdown timed out.");
          process.exitCode = 1;
          resolve();
        }, 5000);
        void daemon.stop().then(() => {
          clearTimeout(timeout);
          resolve();
        });
      };
      process.once("SIGINT", () => shutdown("SIGINT"));
      process.once("SIGTERM", () => shutdown("SIGTERM"));
    });
    return;
  }
  const wired = await wireWeatherPing({ config: config.service, env: process.env });
  try {
    const result = command === "evaluate" ? await wired.service.evaluate() : await wired.service.tick();
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await wired.service.dispose();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
