#!/usr/bin/env node
import {
  connectWeatherPingServer,
  startWeatherPingServer,
  evaluateWeatherPingServer,
  tickWeatherPingServer,
  type Args
} from './starter.js'

function argument(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  // formate args
  const structuredArgs: Args = {}
  if (argument(args, "--url")) {
    structuredArgs.mcpUrl = argument(args, "--url")!
  }
  if (argument(args, "--config") !== undefined) {
    structuredArgs.config = argument(args, "--config")!
  }
  if (argument(args, "--host") !== undefined) {
    structuredArgs.host = argument(args, "--host")!
  }
  if (argument(args, "--data-dir") !== undefined) {
    structuredArgs.dataDir = argument(args, "--data-dir")!
  }
  if (process.env.WEATHERPING_MCP_TOKEN) {
    structuredArgs.token = process.env.WEATHERPING_MCP_TOKEN
  }
  if (argument(args, "--port") !== undefined) {
    structuredArgs.port = Number(argument(args, "--port"));
  }
  
  // 内置
  if (command === "stdio-proxy") {
    const proxy = await connectWeatherPingServer(structuredArgs);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => { void proxy.close().finally(resolve); });
      process.once("SIGTERM", () => { void proxy.close().finally(resolve); });
    });
    return;
  }

  // safe guard
  if (!command || !["serve", "evaluate", "tick"].includes(command)) {
    throw new TypeError("Usage: weatherping <serve|evaluate|tick> [--config <path>] [--data-dir <path>] [--host <host>] [--port <port>] | stdio-proxy --url <url>");
  }
  // 启动服务
  if (command === "serve") {
    const runtime = await startWeatherPingServer(structuredArgs);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => { void runtime.close().finally(resolve); });
      process.once("SIGTERM", () => { void runtime.close().finally(resolve); });
    });
  }
  // 试算
  if (command === 'evaluate') {
    const result = await evaluateWeatherPingServer(structuredArgs);
    console.log(JSON.stringify(result, null, 2));
  }
  // 立即执行一轮完整的评估和播报
  if (command === "tick") {
    const result = await tickWeatherPingServer(structuredArgs);
    console.log(JSON.stringify(result, null, 2));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
