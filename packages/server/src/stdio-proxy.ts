import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

export interface StdioProxy { close(): Promise<void>; }

/** Transparent protocol forwarding keeps direct HTTP and stdio tool schemas identical. */
export async function startStdioProxy(url: string, token?: string): Promise<StdioProxy> {
  const upstream = new Client({ name: "weatherping-stdio-upstream", version: "1.0.0" });
  await upstream.connect(new StreamableHTTPClientTransport(new URL(url), {
    ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {})
  }));
  const local = new Server(
    { name: "weatherping-stdio-proxy", version: "1.0.0" },
    { capabilities: { tools: {}, resources: {} } }
  );
  local.setRequestHandler(ListToolsRequestSchema, () => upstream.listTools());
  local.setRequestHandler(CallToolRequestSchema, (request) => upstream.callTool(request.params));
  local.setRequestHandler(ListResourcesRequestSchema, () => upstream.listResources());
  local.setRequestHandler(ReadResourceRequestSchema, (request) => upstream.readResource(request.params));
  await local.connect(new StdioServerTransport());
  return {
    close: async () => {
      // Both sides are closed even if one transport has already disconnected.
      await Promise.allSettled([local.close(), upstream.close()]);
    }
  };
}
