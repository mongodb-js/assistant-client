import {
  RESERVED_TOOL_NAMES,
  type FunctionToolDefinition,
  type ToolDataPolicy as WireToolDataPolicy,
} from "@mongodb-js/assistant-protocol";
import type { ToolDataPolicy } from "./client.js";
import type { McpToolInfo } from "./mcp.js";
import type { ToolSource } from "./messages.js";

export type JsonSchema = Record<string, unknown>;

export interface ToolExecutionContext<Metadata = unknown> {
  toolCallId: string;
  threadId: string;
  /** Aborted when the user stops or replaces the response. */
  signal: AbortSignal;
  /** The metadata of the message that made the call. */
  messageMetadata?: Metadata;
}

/** A tool that runs in the host app. */
export interface AssistantTool<
  Input = unknown,
  Output = unknown,
  Metadata = unknown
> {
  /** Unique across all tools, and not one the server reserves, such as `skill` or `bash`. */
  name: string;
  description: string;
  /** JSON Schema. With zod: `z.toJSONSchema(schema)`. */
  inputSchema: JsonSchema;
  /** Strict schemas make the model match `inputSchema` exactly. */
  strict: boolean;
  /** Approval is required if this or `approvals.requireApproval` says so. */
  requiresApproval?: boolean;
  dataPolicy?: ToolDataPolicy;
  /** `input` is the model's parsed JSON; validate it. The output is sent to the model. */
  execute(
    input: Input,
    context: ToolExecutionContext<Metadata>
  ): Promise<Output>;
}

export interface ApprovalPolicy {
  /** Tools that need the user's approval, on top of destructive MCP tools. */
  requireApproval?:
    | readonly string[]
    | ((tool: {
        name: string;
        source: ToolSource;
        serverName?: string;
        annotations?: McpToolInfo["annotations"];
      }) => boolean);
}

export function isReservedToolName(name: string): boolean {
  return RESERVED_TOOL_NAMES.includes(name);
}

export function assertToolName(name: string): void {
  if (isReservedToolName(name)) {
    throw new Error(`The tool name "${name}" is reserved by the server.`);
  }
}

export function toWireDataPolicy(
  policy: ToolDataPolicy | undefined
): WireToolDataPolicy | undefined {
  if (!policy) return undefined;
  const { traceInput, traceOutput, storeInput, storeOutput } = policy;
  const entries = Object.entries({
    trace_input: traceInput,
    trace_output: traceOutput,
    store_input: storeInput,
    store_output: storeOutput,
  }).filter(([, value]) => value !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function toFunctionToolDefinition({
  name,
  description,
  inputSchema,
  strict,
  dataPolicy,
}: {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  strict: boolean;
  dataPolicy?: ToolDataPolicy;
}): FunctionToolDefinition {
  const policy = toWireDataPolicy(dataPolicy);
  return {
    type: "function",
    name,
    description,
    parameters: inputSchema,
    strict,
    ...(policy ? { policy } : {}),
  };
}

/** Tool outputs reach the model as text. */
export function serializeToolOutput(output: unknown): string {
  return typeof output === "string"
    ? output
    : JSON.stringify(output ?? null) ?? "null";
}
