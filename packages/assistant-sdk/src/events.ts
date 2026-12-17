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
  /** The `@mongodb-js/assistant-sdk` version. */
  readonly sdk_version: string;
  /** The `surface` passed to `createAssistantClient`. */
  readonly surface: Surface;
  /** The request's entrypoint. Default `"prompt-response"`. */
  readonly entrypoint: string;
  /** From `analytics.orgId`. */
  readonly org_id?: string;
  /** From `analytics.projectId`. */
  readonly project_id?: string;
  /** The conversation. */
  readonly thread_id?: string;
  /** The server's response, once known. */
  readonly response_id?: string;
  /** The `X-Client-Request-Id` of the request. */
  readonly request_id?: string;
  /** ISO 8601, set when the event is emitted. */
  readonly timestamp: string;
}

export type AssistantSdkEventPayload =
  | {
      /**
        Fires when a turn starts for `sendMessage` or `retry`, after
        `prepareTurn`. `client.streamResponse()` also fires it for a
        request that ends with a user message.
       */
      readonly name: "Assistant Prompt Submitted";
      /** How the user sent the message. */
      readonly source: PromptSource;
      /** Set by the Assistant. True when `retry()` resent the latest message. */
      readonly is_retry?: boolean;
      /** From `SendMessageInput.entryPointId`. */
      readonly entry_point_id?: string;
      /** From `SendMessageInput.suggestedPromptId`. */
      readonly suggested_prompt_id?: string;
      /** Skills forced for this turn. */
      readonly skills: readonly string[];
      /** The length of the user message text, in characters. */
      readonly user_input_length: number;
    }
  | {
      /** Fires when a response completes. */
      readonly name: "Assistant Response Generated";
      /** The model that generated the response. */
      readonly model: string;
      /** Time from send to the completed response. */
      readonly latency_ms: number;
      /** Time from send to the first streamed text. */
      readonly time_to_first_token_ms: number;
      /** Agent Skills the response used. */
      readonly skills_used: readonly string[];
      /** Tool calls in the turn. */
      readonly tool_call_count: number;
      /** Sources the response cited. */
      readonly source_count: number;
      /** True when the response is a verified answer. */
      readonly verified_answer: boolean;
    }
  | {
      /** Fires when a turn or request fails. */
      readonly name: "Assistant Response Failed";
      /** Why it failed. */
      readonly error_code: AssistantErrorCode;
      /** True when retrying may succeed. */
      readonly retryable: boolean;
      /** The HTTP status, when the server answered. */
      readonly http_status?: number;
    }
  | {
      /**
        Fires when a turn or request is aborted: by `stop()`, a new
        message, `retry()`, `newConversation()`, or `dispose()`.
       */
      readonly name: "Assistant Response Stopped";
      /** Time from send to the abort. */
      readonly latency_ms: number;
    }
  | {
      /**
        Fires on every `newConversation()`, including Clear chat, even
        when the conversation is empty.
       */
      readonly name: "Assistant New Chat Started";
      /** Messages in the conversation it replaced. */
      readonly message_count: number;
    }
  | {
      /** Fires once per tool call, when it reaches a final status. */
      readonly name: "Assistant Tool Call Finished";
      /** The tool's name. */
      readonly tool_name: string;
      /** Where the tool runs. */
      readonly tool_source: ToolSource;
      /** The MCP server's name, for MCP tools. */
      readonly server_name?: string;
      /** How the call ended. */
      readonly status: FinishedToolCallStatus;
      /**
        Time to the final status, from when the tool started running, or
        from the call when it never ran.
       */
      readonly duration_ms: number;
    }
  | {
      /** Fires when a tool call starts waiting for approval. */
      readonly name: "Assistant Tool Approval Shown";
      /** The tool's name. */
      readonly tool_name: string;
      /** Where the tool runs. */
      readonly tool_source: ToolSource;
      /** The MCP server's name, for MCP tools. */
      readonly server_name?: string;
    }
  | {
      /** Fires when `respondToApproval` decides a pending tool call. */
      readonly name: "Assistant Tool Approval Decided";
      /** The tool's name. */
      readonly tool_name: string;
      /** Where the tool runs. */
      readonly tool_source: ToolSource;
      /** The MCP server's name, for MCP tools. */
      readonly server_name?: string;
      /** The user's decision. The reject reason is text, so it is left out. */
      readonly decision: ApprovalDecision["type"];
    }
  | {
      /** Fires when the server accepts `submitFeedback`. */
      readonly name: "Assistant Feedback Submitted";
      /** The rating. */
      readonly feedback: "positive" | "negative";
      /** True when the user wrote a comment. */
      readonly has_comment: boolean;
      /** The comment's length, in characters. */
      readonly message_length: number;
      /** The feedback labels the user picked. */
      readonly labels: readonly string[];
    };

/** Emitted by @mongodb-js/assistant-ui, or by custom UIs, through `Assistant.track`. */
export type AssistantUiEventPayload =
  | {
      /**
        Fires when the user opens a rendered link with a primary or middle
        click, before `onNavigate` runs.
       */
      readonly name: "Assistant Link Clicked";
      /** Where the link was rendered. */
      readonly kind: "markdown" | "source" | "navigation";
      /** The page a navigation tool picked. Navigation links only. */
      readonly destination?: string;
      /** The link's URL. Omitted for links written by the model. */
      readonly url?: string;
    }
  | {
      /** Fires when the user copies a message or a code block. */
      readonly name: "Assistant Item Copied";
      /** What the user copied. */
      readonly item_copied: "code" | "message";
    }
  | {
      /**
        Shown fires when a promotion first renders in a conversation.
        Clicked fires when the user opens its link.
       */
      readonly name:
        | "Assistant Promotion Shown"
        | "Assistant Promotion Clicked";
      /** The promotion's ID. */
      readonly promotion_id: string;
      /** The promotion's type. */
      readonly promotion_type: string;
      /** The promotion's topic, when it has one. */
      readonly topic?: string;
    }
  | {
      /** Reported by the host, which owns the drawer or modal, when it shows the chat. */
      readonly name: "Assistant Opened";
      /** True when the chat opened without a user action. */
      readonly is_open_by_default: boolean;
    }
  | {
      /** Reported by the host when it hides the chat. */
      readonly name: "Assistant Closed";
    }
  | {
      /**
        Fires when the user toggles fullscreen. `AssistantChat` shows the
        toggle only when `onExpandedChange` is set.
       */
      readonly name: "Assistant Fullscreen Toggled";
      /** True when the chat is now fullscreen. */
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
