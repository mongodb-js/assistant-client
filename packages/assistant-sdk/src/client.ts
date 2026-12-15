import {
  DEFAULT_ENTRYPOINT,
  FeedbackRequestBodySchema,
  GetSkillsResponseSchema,
  RESPONSES_PATH,
  SKILLS_PATH,
  makeMessageFeedbackPath,
  type CreateResponseRequestBody,
  type FeedbackRequestBody,
  type InputItem,
  type ReasoningEffort,
  type SearchContentFilters,
  type SkillInfo,
  type Surface,
  type ToolDefinition,
} from "@mongodb-js/assistant-protocol";
import {
  AssistantError,
  describeZodError,
  toAssistantError,
} from "./errors.js";
import {
  createEventEmitter,
  type AssistantEvent,
  type EmitEvent,
} from "./events.js";
import { makeRequestId } from "./ids.js";
import { CONSOLE_LOGGER, type AssistantLogger } from "./logger.js";
import type { PromptSource } from "./messages.js";
import { toRequestBody } from "./requestBody.js";
import { createResponseStream, type ResponseStream } from "./responseStream.js";
import { createTransport } from "./transport.js";

export interface AnalyticsContext {
  analyticsId?: string;
  segmentUserId?: string;
  segmentAnonymousId?: string;
  orgId?: string;
  projectId?: string;
}

/**
  Every surface calls knowledge.mongodb.com directly and connects
  anonymously. When `privacy.store` is true, and on `submitFeedback`,
  requests use `credentials: 'include'` so the mongodb_assistant_sid
  cookie is sent.
  A same-origin Atlas route and verified identity are future work.
 */
export interface AssistantClientOptions<Metadata = unknown> {
  /** Defaults to https://knowledge.mongodb.com/api/v1. A function is read on every request. */
  baseUrl?: string | (() => string);
  surface: Surface;
  /** Use a function when the org, project or sign-in can change. Read on every request and event. */
  analytics?: AnalyticsContext | (() => AnalyticsContext);
  /** Sent as X-Request-Traffic-Type, e.g. 'cicd.e2e'. */
  trafficType?: string;
  /**
    Extra per-request headers. Throw an `AssistantError` to choose the
    error code; anything else fails the request as a retryable `network` error.
   */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
  /** messageMetadata is set for events that belong to a message. Never part of the event itself. */
  onEvent?: (
    event: AssistantEvent,
    context: { messageMetadata?: Metadata }
  ) => void;
  /** Default: warnings and errors go to the console. */
  logger?: AssistantLogger;
}

export interface PrivacyOptions {
  /** Standard storage. Default false. Always sent. */
  store?: boolean;
  /** Encrypted sensitive storage. Default false. */
  sensitiveStorage?: boolean;
  /**
    Keeps feedback comments in stored conversations when store is false.
    Sent as alwaysStoreCommentOverride. Default true. The server still
    logs sanitized comments for evaluation either way.
   */
  storeFeedbackComments?: boolean;
  /** Default 'minimal'. */
  trace?: "full" | "minimal";
  traceInstructions?: "include" | "omit";
  traceToolDefinitions?: "include" | "omit";
  /** A tool's dataPolicy overrides this. */
  traceToolArguments?: "include" | "omit";
}

export type DataPolicyValue = "include" | "sanitize" | "omit";

export interface ToolDataPolicy {
  traceInput?: DataPolicyValue;
  traceOutput?: DataPolicyValue;
  storeInput?: DataPolicyValue;
  storeOutput?: DataPolicyValue;
}

export interface SkillScope {
  /** Omit for all skills, [] for none. */
  enabled?: readonly string[];
}

export type Skill = SkillInfo;

/** Comment: max 500 characters. Labels: max 10; 1–20 characters each, no whitespace. */
export type Feedback = Omit<FeedbackRequestBody, "alwaysStoreCommentOverride">;

export interface ResponseRequest {
  model: string;
  /** Max 50 items. */
  input: string | readonly InputItem[];
  instructions?: string;
  /** Default 'prompt-response'. The server rejects unknown entrypoints and enforces their privacy requirements. */
  entrypoint?: string;
  /** Telemetry only. Default 'typed' for prompt-response, otherwise 'entry-point'. */
  source?: PromptSource;
  /** Max 30. */
  tools?: readonly ToolDefinition[];
  toolChoice?: "auto" | { type: "function"; name: string };
  privacy?: PrivacyOptions;
  skills?: SkillScope;
  searchContent?: SearchContentFilters;
  /** Requires privacy.store. */
  previousResponseId?: string;
  threadId?: string;
  reasoningEffort?: ReasoningEffort;
  /** Default 1000. The server sets the maximum per model. */
  maxOutputTokens?: number;
}

/** Registry symbol so the ESM and CJS builds recognize each other's clients. */
export const CLIENT_INTERNALS_KEY = "@mongodb-js/assistant-sdk/clientInternals";
const CLIENT_INTERNALS = Symbol.for(CLIENT_INTERNALS_KEY);

/** Responses whose context and feedback state are kept, oldest evicted first. */
export const MAX_TRACKED_RESPONSES = 100;

function trackResponse<Value>(
  map: Map<string, Value>,
  responseId: string,
  value: Value
) {
  map.delete(responseId);
  map.set(responseId, value);
  const oldest = map.keys().next();
  if (map.size > MAX_TRACKED_RESPONSES && !oldest.done) {
    map.delete(oldest.value);
  }
}

/** `Metadata` is the message metadata of the assistants that use this client. */
export interface AssistantClient<Metadata = unknown> {
  streamResponse(
    request: ResponseRequest,
    options?: { signal?: AbortSignal }
  ): ResponseStream;
  /**
    One submission per response. Keeps the comment setting of the last
    `MAX_TRACKED_RESPONSES` responses this client streamed; for any
    other response the server decides whether to keep the comment.
   */
  submitFeedback(responseId: string, feedback: Feedback): Promise<void>;
  listSkills(options?: { signal?: AbortSignal }): Promise<readonly Skill[]>;
  /** @internal What `createAssistant` needs. Also ties the client to its `Metadata`. */
  readonly [CLIENT_INTERNALS]: ClientInternals<Metadata>;
}

export interface ClientInternals<Metadata> {
  logger: AssistantLogger;
  emit: EmitEvent<Metadata>;
  /** Raw stream. Reports no turn events; the caller owns them. */
  streamResponse(
    request: ResponseRequest,
    options: { signal?: AbortSignal; requestId?: string }
  ): ResponseStream;
  submitFeedback(options: {
    responseId: string;
    feedback: Feedback;
    threadId?: string;
    entrypoint: string;
    /** Omit to leave it to the server. */
    storeComment?: boolean;
    messageMetadata?: Metadata;
    /** Runs once the server accepts the feedback, before its event. */
    onSubmitted?: () => void;
  }): Promise<void>;
}

export function getClientInternals<Metadata>(
  client: AssistantClient<Metadata>
): ClientInternals<Metadata> {
  return client[CLIENT_INTERNALS];
}

type UserMessageItem = Extract<InputItem, { role: "user" }>;

const isUserMessage = (item: InputItem): item is UserMessageItem =>
  "role" in item && item.role === "user";

/** The length of the new user message, or undefined when the input continues a turn. */
function getUserInputLength(
  input: ResponseRequest["input"]
): number | undefined {
  if (typeof input === "string") return input.length;
  const message = input.at(-1);
  if (!message || !isUserMessage(message)) return undefined;
  return typeof message.content === "string"
    ? message.content.length
    : message.content[0].text.length;
}

/** Create one client per surface and share it across its features. */
export function createAssistantClient<Metadata = unknown>({
  baseUrl,
  surface,
  analytics,
  trafficType,
  getHeaders,
  fetch,
  onEvent,
  logger = CONSOLE_LOGGER,
}: AssistantClientOptions<Metadata>): AssistantClient<Metadata> {
  const getAnalytics =
    typeof analytics === "function" ? analytics : () => analytics ?? {};
  const transport = createTransport({
    baseUrl,
    surface,
    trafficType,
    getHeaders,
    getAnalytics,
    fetch,
    logger,
  });
  const emit = createEventEmitter({
    onEvent,
    surface,
    getAnalytics,
    logger,
  });
  /** Where each streamed response came from, for its feedback event. */
  const responseContexts = new Map<
    string,
    { entrypoint: string; threadId?: string; storeComment: boolean }
  >();
  const submittedFeedback = new Map<string, true>();

  function reportTurn({
    request,
    stream,
    signal,
  }: {
    request: ResponseRequest;
    stream: ResponseStream;
    signal?: AbortSignal;
  }) {
    const entrypoint = request.entrypoint ?? DEFAULT_ENTRYPOINT;
    const ids = {
      entrypoint,
      threadId: request.threadId,
      requestId: stream.requestId,
    };
    const feedbackContext = {
      entrypoint,
      threadId: request.threadId,
      storeComment: request.privacy?.storeFeedbackComments ?? true,
    };
    const startedAt = Date.now();
    let firstTokenAt: number | undefined;
    const userInputLength = getUserInputLength(request.input);
    if (userInputLength !== undefined) {
      emit(
        {
          name: "Assistant Prompt Submitted",
          source:
            request.source ??
            (entrypoint === DEFAULT_ENTRYPOINT ? "typed" : "entry-point"),
          skills: [],
          user_input_length: userInputLength,
        },
        ids
      );
    }
    (async () => {
      for await (const event of stream) {
        // Recorded on creation, since the server can keep a stopped response.
        if (event.type === "response.created") {
          trackResponse(responseContexts, event.response.id, feedbackContext);
        } else if (event.type === "response.output_text.delta") {
          firstTokenAt ??= Date.now();
          return;
        }
      }
    })().catch(() => undefined);
    stream.completed.then(
      (response) => {
        const latencyMs = Date.now() - startedAt;
        emit(
          {
            name: "Assistant Response Generated",
            model: request.model,
            latency_ms: latencyMs,
            time_to_first_token_ms: firstTokenAt
              ? firstTokenAt - startedAt
              : latencyMs,
            skills_used: response.skillsUsed,
            tool_call_count: response.functionCalls.length,
            source_count: response.sources.length,
            verified_answer: Boolean(response.verifiedAnswer),
          },
          { ...ids, responseId: response.id }
        );
      },
      (error: AssistantError) =>
        emit(
          signal?.aborted
            ? {
                name: "Assistant Response Stopped",
                latency_ms: Date.now() - startedAt,
              }
            : {
                name: "Assistant Response Failed",
                error_code: error.code,
                retryable: error.retryable,
                http_status: error.httpStatus,
              },
          ids
        )
    );
  }

  async function sendFeedback({
    responseId,
    feedback,
    threadId,
    entrypoint,
    storeComment,
    messageMetadata,
    onSubmitted,
  }: Parameters<
    ClientInternals<Metadata>["submitFeedback"]
  >[0]): Promise<void> {
    const comment = feedback.comment || undefined;
    const parsed = FeedbackRequestBodySchema.safeParse({
      ...feedback,
      comment,
      alwaysStoreCommentOverride: comment ? storeComment : undefined,
    });
    if (!parsed.success) {
      throw new AssistantError({
        code: "bad-request",
        message: `Invalid feedback: ${describeZodError(parsed.error)}`,
        cause: parsed.error,
      });
    }
    if (submittedFeedback.has(responseId)) {
      throw new AssistantError({
        code: "bad-request",
        message: "Feedback was already submitted for this response",
      });
    }
    trackResponse(submittedFeedback, responseId, true);
    const requestId = makeRequestId();
    try {
      await transport.send({
        method: "POST",
        path: makeMessageFeedbackPath({ messageId: responseId }),
        body: parsed.data,
        requestId,
        threadId,
        usesSession: true,
      });
    } catch (error) {
      submittedFeedback.delete(responseId);
      throw error;
    }
    onSubmitted?.();
    emit(
      {
        name: "Assistant Feedback Submitted",
        feedback: parsed.data.rating ? "positive" : "negative",
        has_comment: Boolean(parsed.data.comment),
        message_length: parsed.data.comment?.length ?? 0,
        labels: parsed.data.labels ?? [],
      },
      { entrypoint, threadId, responseId, requestId },
      messageMetadata
    );
  }

  function openStream({
    request,
    signal,
    requestId = makeRequestId(),
  }: {
    request: ResponseRequest;
    signal?: AbortSignal;
    requestId?: string;
  }): { stream: ResponseStream; isValid: boolean } {
    let body: CreateResponseRequestBody | undefined;
    let invalid: AssistantError | undefined;
    try {
      body = toRequestBody({ request, analytics: getAnalytics(), surface });
    } catch (error) {
      invalid = toAssistantError({ error, requestId });
    }
    const stream = createResponseStream({
      requestId,
      signal,
      open: async () => {
        if (invalid) throw invalid;
        return transport.send({
          method: "POST",
          path: RESPONSES_PATH,
          body,
          requestId,
          signal,
          threadId: request.threadId,
          entrypoint: request.entrypoint ?? DEFAULT_ENTRYPOINT,
          usesSession: request.privacy?.store ?? false,
        });
      },
    });
    return { stream, isValid: !invalid };
  }

  const internals: ClientInternals<Metadata> = {
    logger,
    emit,
    streamResponse(request, { signal, requestId }) {
      return openStream({ request, signal, requestId }).stream;
    },
    submitFeedback: sendFeedback,
  };

  return {
    streamResponse(request, { signal } = {}) {
      const { stream, isValid } = openStream({ request, signal });
      if (isValid) reportTurn({ request, stream, signal });
      return stream;
    },
    async submitFeedback(responseId, feedback) {
      await sendFeedback({
        responseId,
        feedback,
        entrypoint: DEFAULT_ENTRYPOINT,
        ...responseContexts.get(responseId),
      });
      responseContexts.delete(responseId);
    },
    async listSkills({ signal } = {}) {
      const requestId = makeRequestId();
      const body = await transport.sendForJson({
        method: "GET",
        path: SKILLS_PATH,
        requestId,
        signal,
        usesSession: false,
      });
      const parsed = GetSkillsResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw new AssistantError({
          code: "server",
          message: `Invalid skill catalogue: ${describeZodError(parsed.error)}`,
          requestId,
          cause: parsed.error,
        });
      }
      return parsed.data.skills;
    },
    [CLIENT_INTERNALS]: internals,
  };
}
