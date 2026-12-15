import {
  CreateResponseRequestBodySchema,
  type CreateResponseRequestBody,
  type Surface,
} from "@mongodb-js/assistant-protocol";
import type { AnalyticsContext, ResponseRequest } from "./client.js";
import { AssistantError, describeZodError } from "./errors.js";

function definedEntries(
  record: Record<string, string | undefined>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );
}

const DEFAULT_TRACE = "minimal";

function toFlag(value: boolean | undefined): string | undefined {
  return value === undefined ? undefined : String(value);
}

/** Maps a request to the wire body and validates it before sending. */
export function toRequestBody({
  request,
  analytics,
  surface,
}: {
  request: ResponseRequest;
  analytics: AnalyticsContext;
  surface: Surface;
}): CreateResponseRequestBody {
  const { privacy = {} } = request;
  const store = privacy.store ?? false;
  // The server traces unknown origins in full, so the trace preset is always sent.
  const metadata = definedEntries({
    sensitive_storage: toFlag(privacy.sensitiveStorage),
    trace: privacy.trace ?? DEFAULT_TRACE,
    trace_instructions: privacy.traceInstructions,
    trace_tool_definitions: privacy.traceToolDefinitions,
    trace_tool_arguments: privacy.traceToolArguments,
    analytics_id: analytics.analyticsId,
    org_id: analytics.orgId,
    project_id: analytics.projectId,
    surface,
  });
  const parsed = CreateResponseRequestBodySchema.safeParse({
    model: request.model,
    input:
      typeof request.input === "string" ? request.input : [...request.input],
    instructions: request.instructions || undefined,
    store,
    stream: true,
    previous_response_id: request.previousResponseId,
    tools: request.tools?.length ? [...request.tools] : undefined,
    tool_choice: request.toolChoice,
    metadata,
    skills: request.skills?.enabled
      ? { clientEnabledSkills: [...request.skills.enabled] }
      : undefined,
    internal_tools: request.searchContent
      ? { search_content: request.searchContent }
      : undefined,
    max_output_tokens: request.maxOutputTokens,
    reasoning: request.reasoningEffort
      ? { effort: request.reasoningEffort }
      : undefined,
  });
  if (!parsed.success) {
    throw new AssistantError({
      code: "bad-request",
      message: `Invalid request: ${describeZodError(parsed.error)}`,
      cause: parsed.error,
    });
  }
  return parsed.data;
}
