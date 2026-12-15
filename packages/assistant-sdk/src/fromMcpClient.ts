import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { McpConnection, McpToolInfo, McpToolResult } from "./mcp.js";

export const MCP_CALL_TIMEOUT_MS = 5 * 60_000;

type ClientCallResult = Awaited<ReturnType<Client["callTool"]>>;

function toToolResult(result: ClientCallResult): McpToolResult {
  // Servers on protocol version 2024-10-07 send `toolResult`.
  if ("toolResult" in result) {
    return { structuredContent: result.toolResult };
  }
  return {
    structuredContent: result.structuredContent,
    content: result.content,
    isError: result.isError,
  };
}

/**
  Adapts a connected MCP client. The SDK doesn't answer elicitations, so
  create the client without that capability and run the server read-only,
  or require approval for tools that can write.
 */
export function fromMcpClient(client: Client): McpConnection {
  return {
    async listTools({ signal } = {}) {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, {
          signal,
        });
        tools.push(
          ...page.tools.map(
            ({ name, description, inputSchema, annotations }) => ({
              name,
              description,
              inputSchema,
              annotations,
            })
          )
        );
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool({ name, arguments: args }, { signal }) {
      try {
        const result = await client.callTool(
          { name, arguments: args },
          undefined,
          { signal, timeout: MCP_CALL_TIMEOUT_MS }
        );
        return toToolResult(result);
      } catch (error) {
        if (
          error instanceof McpError &&
          error.code === ErrorCode.RequestTimeout
        ) {
          throw new Error(
            `The MCP tool "${name}" did not finish within ${MCP_CALL_TIMEOUT_MS} ms.`
          );
        }
        throw error;
      }
    },
  };
}
