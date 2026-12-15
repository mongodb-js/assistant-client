import type { ToolDataPolicy } from "./client.js";
import type { JsonSchema } from "./tools.js";

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

export interface McpToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface McpToolResult {
  structuredContent?: unknown;
  content?: readonly unknown[];
  isError?: boolean;
}

export interface McpConnection<Metadata = unknown> {
  /** Called once per turn. `signal` aborts when the turn stops. */
  listTools(options?: {
    signal?: AbortSignal;
  }): Promise<readonly McpToolInfo[]>;
  callTool(
    call: McpToolCall,
    options: {
      signal: AbortSignal;
      toolCallId: string;
      /** Metadata of the message this call belongs to. */
      messageMetadata?: Metadata;
    }
  ): Promise<McpToolResult>;
}

/** The SDK calls the MCP server, e.g. Compass's in-process MongoDB MCP server. */
export interface McpServerConfig<Metadata = unknown> {
  /** The SDK, not the backend, calls this server. */
  type: "client";
  /** Unique per assistant. Tool names must be unique across all tools and servers. */
  name: string;
  /** Usually `fromMcpClient(client)`. */
  connection: McpConnection<Metadata>;
  /** Default: all tools. The backend accepts 30 tools per request in total. */
  includeTool?: (tool: McpToolInfo) => boolean;
  dataPolicy?:
    | ToolDataPolicy
    | ((tool: McpToolInfo) => ToolDataPolicy | undefined);
}
