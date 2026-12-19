import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const TOOLS = [
  "weatherping_status", "weatherping_rules_list", "weatherping_rule_upsert", "weatherping_rule_delete",
  "weatherping_evaluate", "weatherping_tick", "weatherping_test_notify"
] as const;
const RESOURCES = ["weatherping://config", "weatherping://rules", "weatherping://state", "weatherping://log/today"] as const;

export interface StdioProxy { close(): Promise<void>; }

/** WeatherPing-specific MCP facade: no config, adapters or scheduler in this process. */
export async function startStdioProxy(url: string, token?: string): Promise<StdioProxy> {
  const upstream = new Client({ name: "weatherping-stdio-upstream", version: "1.0.0" });
  await upstream.connect(new StreamableHTTPClientTransport(new URL(url), {
    ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {})
  }));
  const local = new McpServer({ name: "weatherping-stdio-proxy", version: "1.0.0" });
  for (const name of TOOLS) {
    local.registerTool(name, {
      description: `Forward ${name} to the single WeatherPing daemon`,
      inputSchema: { ruleId: z.string().optional(), rule: z.record(z.unknown()).optional() }
    }, async (args) => {
      const result = await upstream.callTool({ name, arguments: args });
      return { content: result.content as { type: "text"; text: string }[] };
    });
  }
  for (const uri of RESOURCES) {
    local.registerResource(uri, uri, {}, async () => upstream.readResource({ uri }));
  }
  await local.connect(new StdioServerTransport());
  return {
    close: async () => {
      await local.close();
      await upstream.close();
    }
  };
}

