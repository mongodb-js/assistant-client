import { z } from "zod";
import { ASK_USER_TOOL_NAME } from "./askUser.js";

export const MAX_INPUT_ITEMS = 50;
export const MAX_TOOLS = 30;
/** Characters of the JSON-serialized `tools` array. */
export const MAX_TOOLS_CONTENT_LENGTH = 100_000;
const MAX_FUNCTION_CALL_OUTPUT_ITEMS = 100;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1000;
const MAX_INSTRUCTIONS_LENGTH = 100_000;
const MAX_METADATA_KEYS = 16;
const MAX_METADATA_VALUE_LENGTH = 512;
const MAX_SEARCH_FILTER_VALUES = 1000;
const MAX_CLIENT_ENABLED_SKILLS = 100;
/** Searches every version instead of the current one. */
const ALL_VERSIONS = "all";
/** The server sets these keys itself. */
const RESERVED_METADATA_KEYS = ["conversation_id"];

/** Server-executed tool that is streamed like a client function call. */
export const SKILL_TOOL_NAME = "skill";

/** Tool names clients cannot define, because the server owns them. */
export const RESERVED_TOOL_NAMES: readonly string[] = [
  SKILL_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  "search_content",
  "fetch_page",
  "legacy_content_search",
  // The skill tools' file tools, internal whenever skills are on.
  "bash",
  "readFile",
];

export const REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const REASONING_SUMMARIES = ["auto", "concise", "detailed"] as const;

const DataPolicyValueSchema = z.enum(["include", "sanitize", "omit"]);

const ToolDataPolicySchema = z
  .object({
    trace_input: DataPolicyValueSchema,
    trace_output: DataPolicyValueSchema,
    store_input: DataPolicyValueSchema,
    store_output: DataPolicyValueSchema,
  })
  .partial()
  .strict();

export type ToolDataPolicy = z.infer<typeof ToolDataPolicySchema>;

const FunctionToolSchema = z.object({
  type: z.literal("function"),
  strict: z.boolean(),
  name: z
    .string()
    .min(1)
    .refine((name) => !RESERVED_TOOL_NAMES.includes(name), {
      message: "Tool name is reserved for a server-managed tool",
    }),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()),
  policy: ToolDataPolicySchema.optional(),
});

export type FunctionToolDefinition = z.infer<typeof FunctionToolSchema>;

/** Client tools, including MCP tools the client runs, are sent as function tools. */
export type ToolDefinition = FunctionToolDefinition;

const ToolChoiceSchema = z.union([
  z.literal("auto"),
  z.object({ type: z.literal("function"), name: z.string() }),
]);

const InputTextContentSchema = z.object({
  type: z.literal("input_text"),
  text: z.string(),
});

const OutputTextContentSchema = z.object({
  type: z.literal("output_text"),
  text: z.string(),
});

const UserMessageInputSchema = z.object({
  type: z.literal("message").optional(),
  role: z.literal("user"),
  content: z.union([z.string(), z.tuple([InputTextContentSchema])]),
});

const AssistantMessageInputSchema = z.object({
  type: z.literal("message").optional(),
  role: z.literal("assistant"),
  content: z.union([z.string(), z.tuple([OutputTextContentSchema])]),
});

const SystemMessageInputSchema = z.object({
  type: z.literal("message").optional(),
  role: z.enum(["system", "developer"]),
  content: z.string(),
});

const ItemStatusSchema = z.enum(["in_progress", "completed", "incomplete"]);

const FunctionCallInputSchema = z.object({
  type: z.literal("function_call"),
  call_id: z.string(),
  name: z.string(),
  arguments: z.string(),
  status: ItemStatusSchema.optional(),
});

const FunctionCallOutputInputSchema = z.object({
  type: z.literal("function_call_output"),
  call_id: z.string(),
  output: z.union([
    z.string(),
    z.array(OutputTextContentSchema).max(MAX_FUNCTION_CALL_OUTPUT_ITEMS),
  ]),
  status: ItemStatusSchema.optional(),
});

const ItemReferenceInputSchema = z.object({
  type: z.literal("item_reference"),
  id: z.string(),
});

export const InputItemSchema = z.union([
  UserMessageInputSchema,
  AssistantMessageInputSchema,
  SystemMessageInputSchema,
  FunctionCallInputSchema,
  FunctionCallOutputInputSchema,
  ItemReferenceInputSchema,
]);

export type InputItem = z.infer<typeof InputItemSchema>;

const NonEmptyStringsSchema = z
  .array(z.string())
  .min(1)
  .max(MAX_SEARCH_FILTER_VALUES);

const SearchContentFiltersSchema = z
  .object({
    version: z.union([
      z.literal(ALL_VERSIONS),
      z
        .object({
          label: NonEmptyStringsSchema.optional(),
          isCurrent: z.boolean().optional(),
        })
        .strict(),
    ]),
    data_sources: NonEmptyStringsSchema,
    url: NonEmptyStringsSchema,
    source_type: NonEmptyStringsSchema,
  })
  .partial()
  .strict();

/** Narrows the server's `search_content` tool. */
export type SearchContentFilters = z.infer<typeof SearchContentFiltersSchema>;

const MetadataValueSchema = z.string().max(MAX_METADATA_VALUE_LENGTH);

const ResponseMetadataSchema = z
  .object({
    sensitive_storage: z.enum(["true", "false"]),
    trace: z.enum(["full", "minimal"]),
    trace_instructions: z.enum(["include", "omit"]),
    trace_tool_definitions: z.enum(["include", "omit"]),
    trace_tool_arguments: z.enum(["include", "omit"]),
    analytics_id: MetadataValueSchema,
    // Need allowlisting so they survive store: false.
    auid: MetadataValueSchema,
    org_id: MetadataValueSchema,
    project_id: MetadataValueSchema,
    surface: MetadataValueSchema,
  })
  .partial()
  .catchall(MetadataValueSchema)
  .refine((metadata) => Object.keys(metadata).length <= MAX_METADATA_KEYS, {
    message: `metadata cannot have more than ${MAX_METADATA_KEYS} keys`,
  })
  .refine(
    (metadata) => RESERVED_METADATA_KEYS.every((key) => !(key in metadata)),
    {
      message: `metadata cannot contain the reserved key '${RESERVED_METADATA_KEYS.join(
        "', '"
      )}'`,
    }
  );

function everyFunctionCallHasOutput(input: InputItem[]): boolean {
  return input.every(
    (item, index) =>
      item.type !== "function_call" ||
      input
        .slice(index + 1)
        .some(
          (later) =>
            later.type === "function_call_output" &&
            later.call_id === item.call_id
        )
  );
}

export const CreateResponseRequestBodySchema = z
  .object({
    model: z.string(),
    input: z.union([
      z.string().min(1),
      z
        .array(InputItemSchema)
        .nonempty()
        .max(MAX_INPUT_ITEMS)
        .refine(everyFunctionCallHasOutput, {
          message:
            "Every function_call input must be followed by a function_call_output with the same call_id",
        }),
    ]),
    instructions: z.string().min(1).max(MAX_INSTRUCTIONS_LENGTH).optional(),
    store: z.boolean(),
    stream: z.literal(true),
    conversation: z
      .union([z.string(), z.object({ id: z.string() })])
      .optional(),
    previous_response_id: z.string().optional(),
    tools: z
      .array(FunctionToolSchema)
      .max(MAX_TOOLS)
      .refine(
        (tools) => JSON.stringify(tools).length <= MAX_TOOLS_CONTENT_LENGTH,
        {
          message: `tools cannot be longer than ${MAX_TOOLS_CONTENT_LENGTH} characters as JSON`,
        }
      )
      .optional(),
    tool_choice: ToolChoiceSchema.optional(),
    metadata: ResponseMetadataSchema.optional(),
    skills: z
      .object({
        clientEnabledSkills: z.array(z.string()).max(MAX_CLIENT_ENABLED_SKILLS),
      })
      .optional(),
    internal_tools: z
      .object({
        search_content: SearchContentFiltersSchema.optional(),
        /** Opts in to `ask_user`. Models without support ignore it. */
        ask_user: z
          .strictObject({
            /** Whether each option has a short description. Defaults to true. */
            option_descriptions: z.boolean().optional(),
            /**
              Whether choice questions accept a "Something else" free-text
              answer. Defaults to true.
             */
            something_else: z.boolean().optional(),
          })
          .optional(),
      })
      .optional(),
    max_output_tokens: z.number().int().min(1).optional(),
    user: z.string().optional(),
    reasoning: z
      .strictObject({
        effort: z.enum(REASONING_EFFORTS).optional(),
        summary: z.enum(REASONING_SUMMARIES).nullish(),
      })
      .optional(),
  })
  .refine((body) => !(body.conversation && body.previous_response_id), {
    message: "Send either 'conversation' or 'previous_response_id', not both",
  })
  .refine(
    (body) => body.store || !(body.conversation || body.previous_response_id),
    { message: "'conversation' and 'previous_response_id' require store: true" }
  )
  .refine(
    (body) =>
      body.store ||
      typeof body.input === "string" ||
      body.input.every((item) => item.type !== "item_reference"),
    { message: "'item_reference' inputs require store: true" }
  );

export type CreateResponseRequestBody = z.infer<
  typeof CreateResponseRequestBodySchema
>;
