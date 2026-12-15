import { MAX_TOOLS, type ToolDefinition } from "@mongodb-js/assistant-protocol";
import { createLinkedController, raceAbort } from "./abort.js";
import { AssistantError } from "./errors.js";
import type { AssistantLogger } from "./logger.js";
import type { McpConnection, McpServerConfig, McpToolInfo } from "./mcp.js";
import type { ToolSource } from "./messages.js";
import {
  assertToolName,
  isReservedToolName,
  toFunctionToolDefinition,
  type ApprovalPolicy,
  type AssistantTool,
} from "./tools.js";

/** A server that takes longer to list its tools is left out of the turn. */
export const LIST_TOOLS_TIMEOUT_MS = 10_000;
/** The function names the model provider accepts; MCP allows more. */
const PROVIDER_TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const RESERVED_NAME_WARNING =
  "Skipping an MCP tool whose name the server reserves";
const UNSUPPORTED_NAME_WARNING =
  "Skipping an MCP tool whose name the model can't call";

interface RegisteredToolBase {
  name: string;
  requiresApproval: boolean;
}

export type ClientMcpTool<Metadata = unknown> = RegisteredToolBase & {
  source: "client-mcp";
  serverName: string;
  connection: McpConnection<Metadata>;
};

export type RegisteredTool<Metadata = unknown> =
  | (RegisteredToolBase & {
      source: "client";
      tool: AssistantTool<unknown, unknown, Metadata>;
    })
  | ClientMcpTool<Metadata>;

export interface ToolRegistry<Metadata = unknown> {
  readonly definitions: readonly ToolDefinition[];
  get(name: string): RegisteredTool<Metadata> | undefined;
}

function matchesPolicy({
  approvals,
  tool,
}: {
  approvals?: ApprovalPolicy;
  tool: {
    name: string;
    source: ToolSource;
    serverName?: string;
    annotations?: McpToolInfo["annotations"];
  };
}): boolean {
  const rule = approvals?.requireApproval;
  if (!rule) return false;
  return typeof rule === "function" ? rule(tool) : rule.includes(tool.name);
}

/** MCP tools are destructive unless their annotations say otherwise. */
function isDestructive({ annotations }: McpToolInfo): boolean {
  return (
    annotations?.readOnlyHint !== true && annotations?.destructiveHint !== false
  );
}

/** Why an MCP tool can't be sent to the model, if it can't. */
function getUnusableNameWarning(name: string): string | undefined {
  if (isReservedToolName(name)) return RESERVED_NAME_WARNING;
  if (!PROVIDER_TOOL_NAME_RE.test(name)) return UNSUPPORTED_NAME_WARNING;
  return undefined;
}

async function listServerTools<Metadata>({
  server,
  approvals,
  logger,
  signal,
}: {
  server: McpServerConfig<Metadata>;
  approvals?: ApprovalPolicy;
  logger: AssistantLogger;
  signal: AbortSignal;
}): Promise<{ tool: ClientMcpTool<Metadata>; definition: ToolDefinition }[]> {
  const { name: serverName, connection, includeTool, dataPolicy } = server;
  let infos: readonly McpToolInfo[];
  const { controller: listing, unlink } = createLinkedController({ signal });
  try {
    infos = await raceAbort({
      promise: connection.listTools({ signal: listing.signal }),
      signal,
      timeout: {
        ms: LIST_TOOLS_TIMEOUT_MS,
        error: () =>
          new Error(`Listing tools took over ${LIST_TOOLS_TIMEOUT_MS} ms`),
      },
    });
  } catch (error) {
    listing.abort(error);
    if (signal.aborted) throw error;
    logger.warn("Skipping an MCP server whose tools could not be listed", {
      serverName,
      error,
    });
    return [];
  } finally {
    unlink();
  }
  return infos
    .filter((info) => {
      const warning = getUnusableNameWarning(info.name);
      if (!warning) return includeTool?.(info) ?? true;
      logger.warn(warning, { serverName, toolName: info.name });
      return false;
    })
    .map((info) => ({
      tool: {
        source: "client-mcp",
        name: info.name,
        serverName,
        connection,
        requiresApproval:
          isDestructive(info) ||
          matchesPolicy({
            approvals,
            tool: {
              name: info.name,
              source: "client-mcp",
              serverName,
              annotations: info.annotations,
            },
          }),
      },
      definition: toFunctionToolDefinition({
        name: info.name,
        description: info.description,
        inputSchema: info.inputSchema,
        strict: false,
        dataPolicy:
          typeof dataPolicy === "function" ? dataPolicy(info) : dataPolicy,
      }),
    }));
}

/**
  Lists every tool for one turn. Client MCP tools are listed fresh each
  turn, so tools a server adds or removes apply from the next turn.
 */
export async function createToolRegistry<Metadata>({
  tools = [],
  mcpServers = [],
  approvals,
  logger,
  signal,
}: {
  tools?: readonly AssistantTool<unknown, unknown, Metadata>[];
  mcpServers?: readonly McpServerConfig<Metadata>[];
  approvals?: ApprovalPolicy;
  logger: AssistantLogger;
  /** Aborts listing when the turn stops. */
  signal: AbortSignal;
}): Promise<ToolRegistry<Metadata>> {
  assertToolOptions({ tools, mcpServers });
  const clientEntries = tools.map((tool) => ({
    tool: {
      source: "client" as const,
      name: tool.name,
      tool,
      requiresApproval:
        Boolean(tool.requiresApproval) ||
        matchesPolicy({
          approvals,
          tool: { name: tool.name, source: "client" },
        }),
    },
    definition: toFunctionToolDefinition(tool),
  }));
  const mcpEntries = await Promise.all(
    mcpServers.map((server) =>
      listServerTools({ server, approvals, logger, signal })
    )
  );
  const entries = [...clientEntries, ...mcpEntries.flat()];
  if (entries.length > MAX_TOOLS) {
    throw new AssistantError({
      code: "tool-limit",
      message: `A turn can send at most ${MAX_TOOLS} tools, but it has ${entries.length}. Use includeTool to narrow the MCP servers' tools.`,
    });
  }
  const registered = new Map<string, RegisteredTool<Metadata>>();
  // Client tools were checked up front; this catches MCP tools that clash.
  for (const { tool } of entries) {
    if (registered.has(tool.name)) {
      throw new Error(`Two tools are named "${tool.name}".`);
    }
    registered.set(tool.name, tool);
  }
  return {
    definitions: entries.map(({ definition }) => definition),
    get: (name) => registered.get(name),
  };
}

/** Throws for tool and server settings that can never work. */
function assertToolOptions<Metadata>({
  tools,
  mcpServers,
}: {
  tools: readonly AssistantTool<unknown, unknown, Metadata>[];
  mcpServers: readonly McpServerConfig<Metadata>[];
}): void {
  const toolNames = new Set<string>();
  for (const { name } of tools) {
    assertToolName(name);
    if (toolNames.has(name)) throw new Error(`Two tools are named "${name}".`);
    toolNames.add(name);
  }
  const serverNames = new Set<string>();
  for (const server of mcpServers) {
    if (serverNames.has(server.name)) {
      throw new Error(`Two MCP servers are named "${server.name}".`);
    }
    serverNames.add(server.name);
  }
}
