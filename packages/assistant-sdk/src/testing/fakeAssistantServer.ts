import {
  AGENT_SKILLS_URL_PREFIX,
  CreateResponseRequestBodySchema,
  DEFAULT_API_PREFIX,
  DEFAULT_MAX_OUTPUT_TOKENS,
  FeedbackRequestBodySchema,
  RESPONSES_PATH,
  SERVER_ERROR_CODE,
  SKILLS_PATH,
  SKILL_TOOL_NAME,
  REQUEST_ORIGIN_HEADER,
  VERIFIED_ANSWER_FILENAME,
  makePromotionAnnotation,
  makeSuggestedPromptAnnotation,
  type CreateResponseRequestBody,
  type FileCitationAnnotation,
  type OutputTextAnnotation,
  type PromotionAnnotation,
  type SkillInfo,
} from "@mongodb-js/assistant-protocol";
import type { SourceLink } from "../messages.js";

export type FakeStep =
  | { type: "text"; text: string; chunkSize?: number }
  | { type: "function_call"; name: string; arguments: unknown; callId?: string }
  | { type: "skill_call"; skillName: string; callId?: string }
  | { type: "references"; references: readonly SourceLink[] }
  | { type: "promotion"; promotion: Omit<PromotionAnnotation, "kind"> }
  | { type: "suggested_prompts"; prompts: readonly string[] }
  /** `updatedAt` is ISO 8601. */
  | { type: "verified_answer"; id: string; updatedAt?: string }
  | { type: "error"; code?: string; message: string }
  /** Ends the stream without `response.completed`, like a dropped connection. */
  | { type: "disconnect" }
  | { type: "delay"; ms: number };

export interface FakeHttpError {
  status: number;
  body: unknown;
}

export interface FakeResponsesRequest {
  body: CreateResponseRequestBody;
  headers: Headers;
  /** Zero-based count of `/responses` calls so far. */
  index: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export interface FakeAssistantServerOptions {
  respond(request: FakeResponsesRequest): readonly FakeStep[] | FakeHttpError;
  skillCatalog?: readonly SkillInfo[];
  /** Delay between streamed events, to make UIs look realistic. */
  eventDelayMs?: number;
  /** Return an HTTP status to fail a request, such as 401 for auth tests. */
  failWith?: (request: RecordedRequest) => number | undefined;
}

export interface FakeAssistantServer {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  /** Bodies sent to `/responses`, in order. */
  responseBodies(): CreateResponseRequestBody[];
}

const FAKE_SKILL_URL_PREFIX = `${AGENT_SKILLS_URL_PREFIX}blob/main/skills/`;
const CONTENT_TYPE_HEADER = "Content-Type";
const HTTP_OK = 200;
const HTTP_ACCEPTED = 202;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const ORIGIN_HEADER = "Origin";
const FEEDBACK_PATH_RE = /^\/conversations\/messages\/([^/]+)\/feedback$/;
const DEFAULT_CHUNK_SIZE = 12;
/** Resolves relative base URLs. */
const FAKE_ORIGIN = "http://localhost";
const DEFAULT_TOOL_CHOICE = "auto";
const DEFAULT_TEMPERATURE = 0;
const FAKE_USAGE = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 20,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 30,
};
/** The server's messages for a conversation it can't continue. */
const CONTINUATION_ERRORS = {
  messageNotFound: (id: string) =>
    `Path: body.previous_response_id - Message ${id} not found`,
  messageNotLatest: (id: string) =>
    `Path: body.previous_response_id - Message ${id} is not the latest message in the conversation`,
  conversationNotFound: (id: string) =>
    `Path: body.conversation - Conversation ${id} not found`,
  storeMismatch:
    "Path: body.previous_response_id | body.conversation | body.store - the conversation store flag does not match the store flag provided",
  conversationAndPreviousResponseId:
    "Path: body.conversation | body.previous_response_id - `conversation` and `previous_response_id` cannot be used together",
  storeRequired:
    "Path: body.previous_response_id | body.conversation | body.store - to use previous_response_id or conversation the store flag must be true",
};

type UrlCitationAnnotation = Extract<
  OutputTextAnnotation,
  { type: "url_citation" }
>;

interface FakeConversation {
  id: string;
  store: boolean;
  latestResponseId?: string;
}

class Delay {
  constructor(readonly ms: number) {}
}

function chunk(text: string, size: number): string[] {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`chunkSize must be a positive integer, got ${size}`);
  }
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks;
}

function httpError(
  status: number,
  code: string,
  message: string
): FakeHttpError {
  return { status, body: { error: { type: "error", code, message } } };
}

function invalidRequest(message: string): FakeHttpError {
  return httpError(
    HTTP_BAD_REQUEST,
    SERVER_ERROR_CODE.INVALID_REQUEST,
    message
  );
}

function notFound(message: string): FakeHttpError {
  return httpError(HTTP_NOT_FOUND, SERVER_ERROR_CODE.NOT_FOUND, message);
}

function isHttpError<T extends object>(
  value: T | FakeHttpError
): value is FakeHttpError {
  return "status" in value;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { [CONTENT_TYPE_HEADER]: "application/json" },
  });
}

/** Like `fetch`, rejects with the signal's reason, which is an AbortError unless the caller chose one. */
function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new DOMException("The operation was aborted.", "AbortError")
  );
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    if (signal?.aborted) return reject(abortReason(signal));
    const onAbort = () => {
      clearTimeout(timer);
      if (signal) reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The response object the server sends, built from the request like `makeBaseResponseData`. */
function makeResponseObject({
  body,
  responseId,
  conversationId,
}: {
  body: CreateResponseRequestBody;
  responseId: string;
  conversationId: string;
}) {
  return {
    id: responseId,
    object: "response",
    conversation: { id: conversationId },
    error: null,
    incomplete_details: null,
    instructions: body.instructions ?? null,
    max_output_tokens: body.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    model: body.model,
    output_text: "",
    output: [],
    parallel_tool_calls: true,
    previous_response_id: body.previous_response_id ?? null,
    reasoning: body.reasoning
      ? {
          effort: body.reasoning.effort ?? null,
          summary: body.reasoning.summary ?? null,
        }
      : undefined,
    store: body.store,
    temperature: DEFAULT_TEMPERATURE,
    stream: body.stream,
    tool_choice: body.tool_choice ?? DEFAULT_TOOL_CHOICE,
    tools: body.tools ?? [],
    top_p: null,
    user: body.user,
    metadata: { conversation_id: conversationId, ...body.metadata },
  };
}

/** Mirrors the event order and quirks of the Assistant server's stream. */
function* toEvents({
  steps,
  response,
}: {
  steps: readonly FakeStep[];
  response: ReturnType<typeof makeResponseObject>;
}): Generator<Record<string, unknown> | Delay> {
  const responseId = response.id;
  yield {
    type: "response.created",
    response: { ...response, created_at: Date.now() },
  };
  yield {
    type: "response.in_progress",
    response: { ...response, created_at: Date.now() },
  };
  let pendingSkillAnnotations: FileCitationAnnotation[] = [];
  /** References found so far. Finished messages carry them, and they stream at the end. */
  const references: UrlCitationAnnotation[] = [];
  /** The server's `output_text.done` text covers every message so far. */
  let responseText = "";
  const annotationAdded = ({
    annotation,
    index,
  }: {
    annotation: OutputTextAnnotation;
    index: number;
  }) => ({
    type: "response.output_text.annotation.added",
    annotation,
    annotation_index: index,
    content_index: 0,
    output_index: 0,
    item_id: responseId,
  });
  /** Skill citations are numbered after the references. */
  const skillAnnotationEvents = () =>
    pendingSkillAnnotations.map((annotation, index) =>
      annotationAdded({ annotation, index: references.length + index })
    );

  for (const [stepIndex, step] of steps.entries()) {
    switch (step.type) {
      case "text": {
        const item = {
          type: "message",
          id: responseId,
          role: "assistant",
          status: "in_progress",
          content: [],
        };
        yield { type: "response.output_item.added", output_index: 0, item };
        for (const delta of chunk(
          step.text,
          step.chunkSize ?? DEFAULT_CHUNK_SIZE
        )) {
          yield {
            type: "response.output_text.delta",
            delta,
            content_index: 0,
            output_index: 0,
            item_id: responseId,
            logprobs: [],
          };
        }
        responseText += step.text;
        yield {
          type: "response.output_text.done",
          text: responseText,
          content_index: 0,
          output_index: 0,
          item_id: responseId,
          logprobs: [],
        };
        yield* skillAnnotationEvents();
        yield {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            ...item,
            status: "completed",
            content: [
              {
                type: "output_text",
                text: responseText,
                annotations: [...references, ...pendingSkillAnnotations],
              },
            ],
          },
        };
        pendingSkillAnnotations = [];
        break;
      }
      case "function_call":
      case "skill_call": {
        const isSkill = step.type === "skill_call";
        const callId = step.callId ?? `call_${responseId}_${stepIndex}`;
        const name = isSkill ? SKILL_TOOL_NAME : step.name;
        const args = JSON.stringify(
          isSkill ? { skillName: step.skillName } : step.arguments
        );
        const item = {
          type: "function_call",
          id: responseId,
          call_id: callId,
          name,
          arguments: isSkill ? args : "",
          status: "in_progress",
        };
        yield { type: "response.output_item.added", output_index: 0, item };
        if (!isSkill) {
          for (const delta of chunk(args, DEFAULT_CHUNK_SIZE)) {
            yield {
              type: "response.function_call_arguments.delta",
              item_id: callId,
              output_index: 0,
              delta,
            };
          }
        }
        yield {
          type: "response.function_call_arguments.done",
          arguments: args,
          name,
          output_index: 0,
          item_id: callId,
        };
        yield {
          type: "response.output_item.done",
          output_index: 0,
          item: { ...item, arguments: args, status: "completed" },
        };
        if (isSkill) {
          pendingSkillAnnotations.push({
            type: "file_citation",
            file_id: step.skillName,
            filename: `${FAKE_SKILL_URL_PREFIX}${step.skillName}/SKILL.md`,
            index: 0,
          });
        }
        break;
      }
      case "references":
        references.push(
          ...step.references.map(({ url, title }) => ({
            type: "url_citation" as const,
            url,
            title,
            start_index: 0,
            end_index: 0,
          }))
        );
        break;
      case "promotion":
        yield annotationAdded({
          annotation: makePromotionAnnotation({
            promotion: step.promotion,
            index: 0,
          }),
          index: 0,
        });
        break;
      case "suggested_prompts":
        for (const [index, text] of step.prompts.entries()) {
          yield annotationAdded({
            annotation: makeSuggestedPromptAnnotation({ text, index }),
            index,
          });
        }
        break;
      case "verified_answer":
        yield annotationAdded({
          annotation: {
            type: "file_citation",
            file_id: step.id,
            filename: VERIFIED_ANSWER_FILENAME,
            index: step.updatedAt ? Date.parse(step.updatedAt) : 0,
          },
          index: 0,
        });
        break;
      case "error":
        yield {
          type: "error",
          error: {
            type: "error",
            code: step.code ?? SERVER_ERROR_CODE.SERVER,
            message: step.message,
            param: null,
          },
        };
        return;
      case "delay":
        yield new Delay(step.ms);
        break;
      case "disconnect":
        return;
    }
  }
  yield* skillAnnotationEvents();
  for (const [index, annotation] of references.entries()) {
    yield annotationAdded({ annotation, index });
  }
  yield {
    type: "response.completed",
    response: { ...response, created_at: Date.now(), usage: FAKE_USAGE },
  };
}

function streamResponse({
  steps,
  response,
  signal,
  eventDelayMs,
}: {
  steps: readonly FakeStep[];
  response: ReturnType<typeof makeResponseObject>;
  signal: AbortSignal;
  eventDelayMs: number;
}): Response {
  const encoder = new TextEncoder();
  const events = toEvents({ steps, response });
  let sequenceNumber = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener("abort", () =>
        controller.error(abortReason(signal))
      );
    },
    async pull(controller) {
      try {
        let next = events.next();
        while (!next.done && next.value instanceof Delay) {
          await sleep(next.value.ms, signal);
          next = events.next();
        }
        if (next.done) return controller.close();
        await sleep(eventDelayMs, signal);
        const event: Record<string, unknown> = {
          ...next.value,
          sequence_number: sequenceNumber++,
        };
        controller.enqueue(
          encoder.encode(
            `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`
          )
        );
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, {
    status: HTTP_OK,
    headers: {
      [CONTENT_TYPE_HEADER]: "text/event-stream",
      "x-request-id": response.id,
    },
  });
}

/**
  An in-memory stand-in for the Assistant service. It validates request
  bodies with the shared contract, continues stored conversations only
  from their latest response, and streams events in the same order, with
  the same quirks, as the real server. `fakeAssistantServer.test.ts`
  compares its streams with the server's recordings.
 */
export function createFakeAssistantServer({
  respond,
  skillCatalog = [],
  eventDelayMs = 0,
  failWith,
}: FakeAssistantServerOptions): FakeAssistantServer {
  const requests: RecordedRequest[] = [];
  const ratedMessageIds = new Set<string>();
  let responsesIndex = 0;
  const conversations = new Map<string, FakeConversation>();
  const conversationsByResponse = new Map<string, FakeConversation>();

  /** Finds the conversation a request continues, or starts one, like the server. */
  function resolveConversation(
    body: CreateResponseRequestBody
  ): FakeConversation | FakeHttpError {
    const conversationRef =
      typeof body.conversation === "string"
        ? body.conversation
        : body.conversation?.id;
    const previousResponseId = body.previous_response_id;
    if (conversationRef && previousResponseId) {
      return invalidRequest(
        CONTINUATION_ERRORS.conversationAndPreviousResponseId
      );
    }
    if ((conversationRef || previousResponseId) && !body.store) {
      return invalidRequest(CONTINUATION_ERRORS.storeRequired);
    }
    let conversation: FakeConversation | undefined;
    if (previousResponseId) {
      conversation = conversationsByResponse.get(previousResponseId);
      if (!conversation) {
        return notFound(
          CONTINUATION_ERRORS.messageNotFound(previousResponseId)
        );
      }
      if (conversation.latestResponseId !== previousResponseId) {
        return invalidRequest(
          CONTINUATION_ERRORS.messageNotLatest(previousResponseId)
        );
      }
    } else if (conversationRef) {
      conversation = conversations.get(conversationRef);
      if (!conversation) {
        return notFound(
          CONTINUATION_ERRORS.conversationNotFound(conversationRef)
        );
      }
    }
    if (conversation) {
      return conversation.store === body.store
        ? conversation
        : invalidRequest(CONTINUATION_ERRORS.storeMismatch);
    }
    const created = { id: `conv_${conversations.size}`, store: body.store };
    conversations.set(created.id, created);
    return created;
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    // Listen on the caller's signal; a Request would wrap it in a follower signal.
    const request = new Request(
      input instanceof Request ? input : new URL(input, FAKE_ORIGIN),
      { ...init, signal: null }
    );
    const { method } = request;
    const signal =
      init?.signal ??
      (input instanceof Request ? input.signal : request.signal);
    if (signal.aborted) throw abortReason(signal);
    const { pathname } = new URL(request.url);
    const prefixEnd = pathname.indexOf(DEFAULT_API_PREFIX);
    const path =
      prefixEnd === -1
        ? pathname
        : pathname.slice(prefixEnd + DEFAULT_API_PREFIX.length);
    const text = await request.text();
    const recorded: RecordedRequest = {
      method,
      path,
      headers: request.headers,
      body: text ? JSON.parse(text) : undefined,
    };
    requests.push(recorded);

    const failure = failWith?.(recorded);
    if (failure) return jsonResponse(failure, { error: `Status ${failure}` });
    if (
      !recorded.headers.has(REQUEST_ORIGIN_HEADER) &&
      !recorded.headers.has(ORIGIN_HEADER)
    ) {
      return jsonResponse(HTTP_BAD_REQUEST, {
        error: "No Origin or X-Request-Origin header",
      });
    }

    if (method === "POST" && path === RESPONSES_PATH) {
      const parsed = CreateResponseRequestBodySchema.safeParse(recorded.body);
      if (!parsed.success) {
        return jsonResponse(HTTP_BAD_REQUEST, {
          error: {
            type: "error",
            code: SERVER_ERROR_CODE.INVALID_REQUEST,
            message: parsed.error.message,
          },
        });
      }
      const conversation = resolveConversation(parsed.data);
      if (isHttpError(conversation)) {
        return jsonResponse(conversation.status, conversation.body);
      }
      const index = responsesIndex++;
      const result = respond({
        body: parsed.data,
        headers: recorded.headers,
        index,
      });
      if (isHttpError(result)) return jsonResponse(result.status, result.body);
      const responseId = `resp_${index}`;
      // The server saves a response even when the client stops reading it, but not one that fails.
      if (!result.some(({ type }) => type === "error")) {
        conversation.latestResponseId = responseId;
        conversationsByResponse.set(responseId, conversation);
      }
      return streamResponse({
        steps: result,
        response: makeResponseObject({
          body: parsed.data,
          responseId,
          conversationId: conversation.id,
        }),
        signal,
        eventDelayMs,
      });
    }
    if (method === "GET" && path === SKILLS_PATH) {
      return jsonResponse(HTTP_OK, { skills: skillCatalog });
    }
    const feedbackMessageId = FEEDBACK_PATH_RE.exec(path)?.[1];
    if (method === "POST" && feedbackMessageId) {
      const parsed = FeedbackRequestBodySchema.safeParse(recorded.body);
      if (!parsed.success) {
        return jsonResponse(HTTP_BAD_REQUEST, { error: parsed.error.message });
      }
      if (ratedMessageIds.has(feedbackMessageId)) {
        return jsonResponse(HTTP_BAD_REQUEST, {
          error: "Message already has feedback: rating",
        });
      }
      ratedMessageIds.add(feedbackMessageId);
      return new Response(null, { status: HTTP_ACCEPTED });
    }
    return jsonResponse(HTTP_NOT_FOUND, { error: "Not Found" });
  };

  return {
    fetch: fakeFetch,
    requests,
    responseBodies: () =>
      requests
        .filter(({ path }) => path === RESPONSES_PATH)
        .map(({ body }) => CreateResponseRequestBodySchema.parse(body)),
  };
}
