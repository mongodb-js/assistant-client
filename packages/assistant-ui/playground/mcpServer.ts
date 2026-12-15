import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { fromMcpClient } from "@mongodb-js/assistant-sdk/mcp";

export const DROP_COLLECTION_TOOL_NAME = "drop-collection";

/**
  An in-page stand-in for the MongoDB MCP server. Its destructive tool
  needs the user's approval in the SDK.
 */
export async function connectDemoMcpServer() {
  const server = new Server(
    { name: "mongodb-demo", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: DROP_COLLECTION_TOOL_NAME,
        description: "Drops a collection.",
        inputSchema: {
          type: "object",
          properties: { namespace: { type: "string" } },
          required: ["namespace"],
        },
        annotations: { destructiveHint: true },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const namespace = String(params.arguments?.namespace);
    return { content: [{ type: "text", text: `Dropped ${namespace}.` }] };
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "assistant-playground",
    version: "1.0.0",
  });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return fromMcpClient(client);
}
