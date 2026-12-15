import type { Surface } from "@mongodb-js/assistant-protocol";
import type { AnalyticsContext } from "./client.js";
import type { AssistantErrorCode } from "./errors.js";
import type { AssistantLogger } from "./logger.js";
import type {
  ApprovalDecision,
  FinishedToolCallStatus,
  PromptSource,
  ToolSource,
} from "./messages.js";
import { SDK_VERSION } from "./version.js";

export interface AssistantEventContext {
  readonly sdk_version: string;
  readonly surface: Surface;
  readonly entrypoint: string;
  /** From analytics.orgId. */
  readonly org_id?: string;
  /** From analytics.projectId. */
  readonly project_id?: string;
  readonly thread_id?: string;
  readonly response_id?: string;
  readonly request_id?: string;
  /** ISO 8601. */
  readonly timestamp: string;
}

export type AssistantSdkEventPayload =
  | {
      readonly name: "Assistant Prompt Submitted";
      readonly source: PromptSource;
      /** Set by the Assistant. True when `retry()` resent the latest message. */
      readonly is_retry?: boolean;
      readonly entry_point_id?: string;
      readonly suggested_prompt_id?: string;
      readonly skills: readonly string[];
      /** The length of the user message text, in characters. */
      readonly user_input_length: number;
    }
  | {
      readonly name: "Assistant Response Generated";
      readonly model: string;
      readonly latency_ms: number;
      readonly time_to_first_token_ms: number;
      readonly skills_used: readonly string[];
      readonly tool_call_count: number;
      readonly source_count: number;
      readonly verified_answer: boolean;
    }
  | {
      readonly name: "Assistant Response Failed";
      readonly error_code: AssistantErrorCode;
      readonly retryable: boolean;
      readonly http_status?: number;
    }
  | { readonly name: "Assistant Response Stopped"; readonly latency_ms: number }
  | {
      readonly name: "Assistant New Chat Started";
      /** Messages in the conversation it replaced. */
      readonly message_count: number;
    }
  | {
      readonly name: "Assistant Tool Call Finished";
      readonly tool_name: string;
      readonly tool_source: ToolSource;
      readonly server_name?: string;
      readonly status: FinishedToolCallStatus;
      readonly duration_ms: number;
    }
  | {
      readonly name: "Assistant Tool Approval Shown";
      readonly tool_name: string;
      readonly tool_source: ToolSource;
      readonly server_name?: string;
    }
  | {
      readonly name: "Assistant Tool Approval Decided";
      readonly tool_name: string;
      readonly tool_source: ToolSource;
      readonly server_name?: string;
      /** The reject reason is text, so it is left out. */
      readonly decision: ApprovalDecision["type"];
    }
  | {
      readonly name: "Assistant Feedback Submitted";
      readonly feedback: "positive" | "negative";
      readonly has_comment: boolean;
      readonly message_length: number;
      readonly labels: readonly string[];
    };

/** Emitted by @mongodb-js/assistant-ui, or by custom UIs, through `Assistant.track`. */
export type AssistantUiEventPayload =
  | {
      readonly name: "Assistant Link Clicked";
      readonly kind: "markdown" | "source" | "navigation";
      /** Navigation links only. */
      readonly destination?: string;
      /** Omitted for links written by the model. */
      readonly url?: string;
    }
  | {
      readonly name: "Assistant Item Copied";
      readonly item_copied: "code" | "message";
    }
  | {
      readonly name:
        | "Assistant Promotion Shown"
        | "Assistant Promotion Clicked";
      readonly promotion_id: string;
      readonly promotion_type: string;
      readonly topic?: string;
    }
  /** The host owns the drawer or modal, so it tracks these. */
  | {
      readonly name: "Assistant Opened";
      readonly is_open_by_default: boolean;
    }
  | { readonly name: "Assistant Closed" }
  | {
      readonly name: "Assistant Fullscreen Toggled";
      readonly expanded: boolean;
    };

export type AssistantEventPayload =
  | AssistantSdkEventPayload
  | AssistantUiEventPayload;

/** Never carries prompt, response, context, tool input or tool output text. */
export type AssistantEvent = AssistantEventContext & AssistantEventPayload;

export interface EventIds {
  entrypoint: string;
  threadId?: string;
  responseId?: string;
  requestId?: string;
}

export type EmitEvent<Metadata> = (
  payload: AssistantEventPayload,
  ids: EventIds,
  messageMetadata?: Metadata
) => void;

export function createEventEmitter<Metadata>({
  onEvent,
  surface,
  getAnalytics,
  logger,
}: {
  onEvent?: (
    event: AssistantEvent,
    context: { messageMetadata?: Metadata }
  ) => void;
  surface: Surface;
  getAnalytics: () => AnalyticsContext;
  logger: AssistantLogger;
}): EmitEvent<Metadata> {
  return (payload, ids, messageMetadata) => {
    if (!onEvent) return;
    try {
      const { orgId, projectId } = getAnalytics();
      onEvent(
        {
          sdk_version: SDK_VERSION,
          surface,
          entrypoint: ids.entrypoint,
          org_id: orgId,
          project_id: projectId,
          thread_id: ids.threadId,
          response_id: ids.responseId,
          request_id: ids.requestId,
          timestamp: new Date().toISOString(),
          ...payload,
        },
        { messageMetadata }
      );
    } catch (error) {
      logger.warn("Reporting an event failed", { event: payload.name, error });
    }
  };
}
