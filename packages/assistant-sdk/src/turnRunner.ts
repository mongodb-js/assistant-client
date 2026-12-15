import {
  SKILL_TOOL_NAME,
  formatUserMessageContent,
  type InputItem,
  type OutputItem,
  type SearchContentFilters,
} from "@mongodb-js/assistant-protocol";
import { raceAbort, waitUnlessAborted } from "./abort.js";
import { getReplayableItems } from "./accumulator.js";
import type { SendMessageInput } from "./assistant.js";
import type { ClientInternals, PrivacyOptions, SkillScope } from "./client.js";
import {
  getResponseId,
  getSkillsUsed,
  toAssistantMessage,
  type TurnEvent,
  type TurnState,
} from "./conversationState.js";
import {
  AssistantError,
  toAssistantError,
  type AssistantErrorCode,
} from "./errors.js";
import type { AssistantSdkEventPayload, EventIds } from "./events.js";
import type { History } from "./history.js";
import { makeRequestId } from "./ids.js";
import { isRecord } from "./json.js";
import type { LedgerState } from "./inputLedger.js";
import type { McpServerConfig } from "./mcp.js";
import type {
  ApprovalDecision,
  FinishedToolCallStatus,
  PromptSource,
  ToolCallResult,
  ToolCall,
  ToolSource,
} from "./messages.js";
import {
  createToolRegistry,
  type RegisteredTool,
  type ToolRegistry,
} from "./toolRegistry.js";
import {
  serializeToolOutput,
  type ApprovalPolicy,
  type AssistantTool,
} from "./tools.js";

const DEFAULT_REJECTION_REASON = "The user rejected this tool call.";
/** Sent when a new message replaces a turn that waits for approval. */
export const INTERRUPTED_REASON =
  "The user sent a new message instead of answering this approval.";
const CANCELLED_OUTPUT = {
  error: "The user stopped the response before this tool finished.",
};
const STEP_LIMIT_OUTPUT = {
  error: "This tool did not run: the response reached its limit of tool calls.",
};
/** Longer outputs are cut, so one large result cannot fail the next request. */
export const MAX_TOOL_OUTPUT_LENGTH = 100_000;
const TRUNCATED_NOTE = `\n[Truncated: the output was over ${MAX_TOOL_OUTPUT_LENGTH} characters.]`;
/**
  The server stores a response after its stream ends, so a continuation
  can briefly find its previous response missing.
 */
const MISSING_RESPONSE_RETRY_DELAYS_MS = [250, 500, 1000, 2000];

/**
  Ends where the client stopped reading. The server keeps generating
  and saves the response, so a stored conversation keeps the round.
 */
const CLIENT_SIDE_ENDS: ReadonlySet<AssistantErrorCode> = new Set([
  "aborted",
  "stream-interrupted",
]);

export type TurnStatus = "complete" | "stopped" | "failed";

/** Everything one turn sends, resolved from the options and `prepareTurn`. */
export interface TurnSettings<Metadata> {
  model: string;
  entrypoint: string;
  instructions?: string;
  context?: string;
  tools?: readonly AssistantTool<unknown, unknown, Metadata>[];
  mcpServers?: readonly McpServerConfig<Metadata>[];
  approvals?: ApprovalPolicy;
  privacy: PrivacyOptions & { store: boolean };
  skills?: SkillScope;
  searchContent?: SearchContentFilters;
  maxToolSteps: number;
}

/** What the server keeps of a stored round that is still streaming. */
export interface UnsettledRound {
  readonly responseId: string;
  readonly context?: string;
  /** The round's prompt is not counted toward the stored limit yet. */
  readonly isUncountedPrompt: boolean;
  readonly ledger: LedgerState;
}

export interface TurnHandle {
  /** Settles with how the turn ended; never rejects. */
  readonly done: Promise<TurnStatus>;
  /** Cancels running and pending calls. */
  stop(): void;
  /** The stored round the server saves even if the turn ends now. */
  getUnsettledRound(): UnsettledRound | undefined;
  /** Rejects pending approvals with `INTERRUPTED_REASON`, then stops. */
  interrupt(): void;
  respondToApproval(toolCallId: string, decision: ApprovalDecision): void;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

function parseInput(text: string): unknown {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return undefined;
  }
}

/** Valid JSON, and for an MCP tool an object of arguments. */
function isRunnableInput({
  source,
  input,
}: {
  source: ToolSource;
  input: unknown;
}): boolean {
  return input !== undefined && (source !== "client-mcp" || isRecord(input));
}

function toolOutput(callId: string, output: unknown): InputItem {
  const serialized = serializeToolOutput(output);
  return {
    type: "function_call_output",
    call_id: callId,
    output:
      serialized.length > MAX_TOOL_OUTPUT_LENGTH
        ? serialized.slice(0, MAX_TOOL_OUTPUT_LENGTH) + TRUNCATED_NOTE
        : serialized,
  };
}

function rejectionFor(
  callId: string,
  reason = DEFAULT_REJECTION_REASON
): InputItem {
  return toolOutput(callId, { error: reason });
}

function getErrorText({
  name,
  content = [],
}: {
  name: string;
  content?: readonly unknown[];
}): string {
  const text = content
    .flatMap((item) =>
      isRecord(item) && typeof item.text === "string" ? [item.text] : []
    )
    .join("\n");
  return text || `The tool "${name}" failed.`;
}

function makePromptSubmitted<Metadata>({
  input,
  source,
  isRetry,
}: {
  input: SendMessageInput<Metadata>;
  source: PromptSource;
  isRetry: boolean;
}): AssistantSdkEventPayload {
  return {
    name: "Assistant Prompt Submitted",
    source,
    is_retry: isRetry,
    entry_point_id: input.entryPointId,
    suggested_prompt_id: input.suggestedPromptId,
    skills: input.skills ?? [],
    user_input_length: input.text.length,
  };
}

function makeResponseFailed(error: AssistantError): AssistantSdkEventPayload {
  return {
    name: "Assistant Response Failed",
    error_code: error.code,
    retryable: error.retryable,
    http_status: error.httpStatus,
  };
}

/** Reports a turn that failed before anything was sent, as when `prepareTurn` throws. */
export function reportUnsentTurn<Metadata>({
  internals,
  context,
  input,
  source,
  isRetry,
  messageMetadata,
  error,
  finish,
}: {
  internals: ClientInternals<Metadata>;
  context: EventIds;
  input: SendMessageInput<Metadata>;
  source: PromptSource;
  isRetry: boolean;
  messageMetadata?: Metadata;
  error: AssistantError;
  /** Ends the turn before its failure is reported. */
  finish: () => void;
}): void {
  internals.emit(
    makePromptSubmitted({ input, source, isRetry }),
    context,
    messageMetadata
  );
  finish();
  internals.emit(makeResponseFailed(error), context, messageMetadata);
}

/**
  Runs one user turn: requests and tool round trips. It
  reports what the user sees through `dispatch` and keeps what they do
  not (abort, timings, the tool registry) to itself.
 */
export function startTurn<Metadata>({
  messageId,
  threadId,
  history,
  countsTowardLimit,
  input,
  source,
  isRetry,
  messageMetadata,
  settings,
  internals,
  dispatch,
  getTurn,
}: {
  messageId: string;
  threadId: string;
  /** The conversation's history, or a fresh one when the turn is isolated. */
  history: History;
  countsTowardLimit: boolean;
  input: SendMessageInput<Metadata>;
  source: PromptSource;
  /** `retry()` resent the latest message. */
  isRetry: boolean;
  /** Passed to tools and events as `messageMetadata`. */
  messageMetadata?: Metadata;
  settings: TurnSettings<Metadata>;
  internals: ClientInternals<Metadata>;
  dispatch: (event: TurnEvent & { messageId: string }) => void;
  /** This turn's state, until it finishes or the conversation is replaced. */
  getTurn: () => TurnState<Metadata> | undefined;
}): TurnHandle {
  const { ledger } = history;
  const controller = new AbortController();
  const { signal } = controller;
  const { model, entrypoint, privacy } = settings;
  const { store } = privacy;
  const tools = new Map<string, RegisteredTool<Metadata>>();
  /** Every call this turn added, so it is reported even after a new conversation replaces the turn. */
  const calls = new Map<
    string,
    { name: string; source: ToolSource; serverName?: string; startedAt: number }
  >();
  /** Calls to tools with a data policy. */
  const hasDataPolicy = new Set<string>();
  /** How each finished call was reported. */
  const reported = new Map<string, FinishedToolCallStatus>();
  const decisions = new Map<string, Deferred<ApprovalDecision>>();
  /** What a rejected call answers, kept until its response completes. */
  const rejections = new Map<string, InputItem>();
  /** The prompt event carries the first round's request ID. */
  let requestId = makeRequestId();

  let isStreaming = false;
  let isPromptCounted = false;
  let exportKeptLedger: (() => LedgerState) | undefined;

  const send = (event: TurnEvent) => dispatch({ ...event, messageId });
  const getToolCall = (id: string) => getTurn()?.toolCalls.get(id);

  function emit(payload: AssistantSdkEventPayload, responseId?: string) {
    const turn = getTurn();
    internals.emit(
      payload,
      {
        entrypoint,
        threadId,
        responseId: responseId ?? (turn && getResponseId(turn)),
        requestId,
      },
      messageMetadata
    );
  }

  function addToolCall(toolCall: ToolCall) {
    if (calls.has(toolCall.id)) return;
    calls.set(toolCall.id, {
      name: toolCall.name,
      source: toolCall.source,
      serverName: toolCall.serverName,
      startedAt: Date.now(),
    });
    send({ type: "tool-call-added", toolCall });
  }

  function updateToolCall(
    toolCallId: string,
    patch: Partial<Omit<ToolCall, "id">>
  ) {
    send({ type: "tool-call-updated", toolCallId, patch });
  }

  function requestApproval(
    toolCallId: string,
    approval: NonNullable<ToolCall["approval"]>
  ) {
    updateToolCall(toolCallId, { status: "pending-approval", approval });
    const call = calls.get(toolCallId);
    if (!call) return;
    emit({
      name: "Assistant Tool Approval Shown",
      tool_name: call.name,
      tool_source: call.source,
      server_name: call.serverName,
    });
  }

  /** Records a call's final state and reports it, once. */
  function finishToolCall(toolCallId: string, patch: ToolCallResult) {
    const call = calls.get(toolCallId);
    if (!call || reported.has(toolCallId)) return;
    reported.set(toolCallId, patch.status);
    updateToolCall(toolCallId, patch);
    emit({
      name: "Assistant Tool Call Finished",
      tool_name: call.name,
      tool_source: call.source,
      server_name: call.serverName,
      status: patch.status,
      duration_ms: Date.now() - call.startedAt,
    });
  }

  /**
    Gives the model a call's result. A result that arrives after the
    turn cancelled the call still counts while its output is owed, and
    the transcript is updated to match what the model sees. A later
    request may not carry the tool's data policy, so a result bound by
    one stays in this turn and a late one leaves the fallback in place.
   */
  function deliverToolResult(
    toolCallId: string,
    patch: ToolCallResult,
    output: InputItem
  ) {
    const isPolicyBound = hasDataPolicy.has(toolCallId);
    const reportedStatus = reported.get(toolCallId);
    if (reportedStatus === undefined) {
      ledger.fulfil(toolCallId, output, { isTurnScoped: isPolicyBound });
      finishToolCall(toolCallId, patch);
      return;
    }
    if (reportedStatus !== "cancelled" || isPolicyBound) return;
    if (ledger.fulfil(toolCallId, output)) {
      send({ type: "tool-call-settled", toolCallId, patch });
    }
  }

  function decisionFor(toolCallId: string): Deferred<ApprovalDecision> {
    const existing = decisions.get(toolCallId);
    if (existing) return existing;
    const deferred = createDeferred<ApprovalDecision>();
    decisions.set(toolCallId, deferred);
    return deferred;
  }

  /** A decision made before anyone waits is kept until it is read. Rejects once the turn stops. */
  async function waitForDecision(toolCallId: string) {
    try {
      return await raceAbort({
        promise: decisionFor(toolCallId).promise,
        signal,
      });
    } finally {
      decisions.delete(toolCallId);
    }
  }

  /** Turns a function call into a tool call the server is owed an answer for. */
  function trackItem({
    item,
    isDone,
    registry,
    sawCall,
    canRun,
  }: {
    item: OutputItem;
    isDone: boolean;
    registry: ToolRegistry<Metadata>;
    sawCall: (callId: string, fallback: InputItem) => void;
    /** False past the step limit, so no approval is asked for a call that won't run. */
    canRun: boolean;
  }) {
    if (item.type !== "function_call" || item.name === SKILL_TOOL_NAME) return;
    const tool = registry.get(item.name);
    if (!isDone) {
      sawCall(item.call_id, toolOutput(item.call_id, CANCELLED_OUTPUT));
      if (tool) tools.set(item.call_id, tool);
      const definition = registry.definitions.find(
        ({ name }) => name === item.name
      );
      if (definition?.policy) hasDataPolicy.add(item.call_id);
      addToolCall({
        id: item.call_id,
        name: item.name,
        source: tool?.source ?? "client",
        serverName: tool?.source === "client-mcp" ? tool.serverName : undefined,
        input: undefined,
        status: "running",
      });
      return;
    }
    const input = parseInput(item.arguments);
    updateToolCall(item.call_id, { input });
    if (
      tool?.requiresApproval &&
      canRun &&
      isRunnableInput({ source: tool.source, input })
    ) {
      requestApproval(item.call_id, { kind: "policy" });
    }
  }

  /** Streams one request. Returns the IDs of the calls it needs answered. */
  async function streamRound({
    registry,
    isContinuation,
    newItems,
    canRunCalls,
    onKept,
    onFirstToken,
  }: {
    registry: ToolRegistry<Metadata>;
    /** A later round of the turn, answering the previous round's calls. */
    isContinuation: boolean;
    newItems: readonly InputItem[];
    canRunCalls: boolean;
    /** The server keeps the request, so it counts toward a stored conversation. */
    onKept: () => void;
    onFirstToken: () => void;
  }): Promise<string[]> {
    // Not `throwIfAborted()`, which Chrome 97 lacks.
    if (signal.aborted) {
      throw new AssistantError({ code: "aborted", message: "Request aborted" });
    }
    if (isContinuation) requestId = makeRequestId();
    const round = ledger.beginRound(newItems);
    exportKeptLedger = round.exportKept;
    const callIds: string[] = [];
    const sawCall = (callId: string, fallback: InputItem) => {
      callIds.push(callId);
      round.sawCall(callId, fallback);
    };
    const request = {
      model,
      input: round.input,
      instructions: input.instructions ?? settings.instructions,
      entrypoint,
      tools: registry.definitions,
      privacy,
      skills: settings.skills,
      searchContent: settings.searchContent,
      previousResponseId: store ? history.previousResponseId : undefined,
      threadId,
    };
    send({ type: "round-started" });
    for (let attempt = 0; ; attempt++) {
      const stream = internals.streamResponse(request, { signal, requestId });
      let isOpen = false;
      try {
        for await (const event of stream) {
          isOpen = true;
          isStreaming = true;
          if (event.type === "response.output_text.delta") onFirstToken();
          if (
            event.type === "response.output_item.added" ||
            event.type === "response.output_item.done"
          ) {
            trackItem({
              item: event.item,
              isDone: event.type === "response.output_item.done",
              registry,
              sawCall,
              canRun: canRunCalls,
            });
          }
          send({ type: "stream-event", event });
        }
        const response = await stream.completed;
        if (store) history.previousResponseId = response.id;
        const roundState = getTurn()?.rounds.at(-1);
        round.commit(roundState ? getReplayableItems(roundState) : []);
        onKept();
        return callIds;
      } catch (error) {
        const assistantError = toAssistantError({ error, signal });
        const isPreviousResponseMissing =
          store &&
          isContinuation &&
          !isOpen &&
          assistantError.code === "conversation-not-found";
        const retryDelayMs = isPreviousResponseMissing
          ? MISSING_RESPONSE_RETRY_DELAYS_MS.at(attempt)
          : undefined;
        if (
          retryDelayMs !== undefined &&
          (await waitUnlessAborted({ ms: retryDelayMs, signal }))
        ) {
          requestId = makeRequestId();
          continue;
        }
        const isSaved = isOpen && CLIENT_SIDE_ENDS.has(assistantError.code);
        round.abandon({ isSaved });
        // A call rejected while streaming is owed only now that the round settled.
        rejections.forEach((rejection, callId) =>
          fulfilRejection(callId, rejection)
        );
        if (store && isSaved) {
          history.previousResponseId =
            getTurn()?.rounds.at(-1)?.id ?? history.previousResponseId;
          onKept();
        }
        throw assistantError;
      } finally {
        isStreaming = false;
      }
    }
  }

  /** Answers one call: waits for approval, runs it, and owes its output. */
  async function resolveCall(toolCallId: string) {
    const call = getToolCall(toolCallId);
    if (!call) return;
    // A rejection made while streaming is owed only once its response completes.
    const rejection = rejections.get(toolCallId);
    if (rejection) {
      fulfilRejection(toolCallId, rejection);
      return;
    }
    if (call.status !== "pending-approval" && call.status !== "running") return;
    const fail = (error: string) =>
      deliverToolResult(
        toolCallId,
        { status: "failed", error },
        toolOutput(toolCallId, { error })
      );
    try {
      if (call.status === "pending-approval") {
        const decision = await waitForDecision(toolCallId);
        if (decision.type === "reject") return;
      }
      const tool = tools.get(toolCallId);
      if (!tool) {
        fail(`The tool "${call.name}" is not available.`);
        return;
      }
      if (call.input === undefined) {
        fail("The tool input is not valid JSON.");
        return;
      }
      // A host callback can stop the turn while earlier calls start.
      if (signal.aborted) return;
      const started = calls.get(toolCallId);
      if (started) started.startedAt = Date.now();
      if (tool.source === "client") {
        const output = await tool.tool.execute(call.input, {
          toolCallId,
          threadId,
          signal,
          messageMetadata,
        });
        deliverToolResult(
          toolCallId,
          { status: "succeeded", output },
          toolOutput(toolCallId, output)
        );
        return;
      }
      if (!isRecord(call.input)) {
        fail("The tool input must be a JSON object.");
        return;
      }
      const result = await tool.connection.callTool(
        { name: tool.name, arguments: call.input },
        { signal, toolCallId, messageMetadata }
      );
      if (!result.isError) {
        const output = result.structuredContent ?? result.content;
        deliverToolResult(
          toolCallId,
          { status: "succeeded", output },
          toolOutput(toolCallId, output)
        );
        return;
      }
      const error = getErrorText({ name: call.name, content: result.content });
      // A failed call explains itself in `content`, which the model needs even beside structured data.
      const output = result.content?.length
        ? result.content
        : result.structuredContent ?? { error };
      deliverToolResult(
        toolCallId,
        { status: "failed", output, error },
        toolOutput(toolCallId, output)
      );
    } catch (error) {
      if (signal.aborted) return;
      internals.logger.debug("Tool call failed", {
        toolName: call.name,
        toolCallId,
        error,
      });
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** Reports calls still open when the turn ends, then the turn itself. */
  function finish({
    status,
    error,
  }: {
    status: TurnStatus;
    error?: AssistantError;
  }): TurnStatus {
    for (const toolCallId of calls.keys()) {
      finishToolCall(toolCallId, { status: "cancelled" });
    }
    ledger.endTurn();
    send({ type: "turn-finished", status, error });
    internals.logger.debug("Assistant turn finished", {
      messageId,
      status,
      code: error?.code,
    });
    return status;
  }

  /** Finishes the turn before reporting it, so onEvent handlers see the final state. */
  function finishAndReport({
    payload,
    status,
    error,
  }: {
    payload: AssistantSdkEventPayload;
    status: TurnStatus;
    error?: AssistantError;
  }): TurnStatus {
    const turn = getTurn();
    const responseId = turn && getResponseId(turn);
    finish({ status, error });
    emit(payload, responseId);
    return status;
  }

  function reportStopped({ startTime }: { startTime: number }): TurnStatus {
    return finishAndReport({
      payload: {
        name: "Assistant Response Stopped",
        latency_ms: Date.now() - startTime,
      },
      status: "stopped",
    });
  }

  async function run(): Promise<TurnStatus> {
    const startTime = Date.now();
    let firstTokenAt: number | undefined;
    try {
      const { context } = settings;
      const newItems: InputItem[] = [
        ...(context && context !== history.lastSentContext
          ? [{ role: "developer" as const, content: context }]
          : []),
        { role: "user", content: formatUserMessageContent(input) },
      ];
      const registry = await createToolRegistry({
        tools: settings.tools,
        mcpServers: settings.mcpServers,
        approvals: settings.approvals,
        logger: internals.logger,
        signal,
      });
      const { maxToolSteps } = settings;
      for (let step = 0; ; step++) {
        const callIds = await streamRound({
          registry,
          isContinuation: step > 0,
          newItems: step === 0 ? newItems : [],
          canRunCalls: step < maxToolSteps,
          onKept: () => {
            if (step !== 0) return;
            if (context) history.lastSentContext = context;
            if (countsTowardLimit) {
              isPromptCounted = true;
              send({ type: "prompt-stored" });
            }
          },
          onFirstToken: () => (firstTokenAt ??= Date.now()),
        });
        if (callIds.length === 0) break;
        if (step >= maxToolSteps) {
          callIds.forEach((callId) =>
            ledger.fulfil(callId, toolOutput(callId, STEP_LIMIT_OUTPUT))
          );
          throw new AssistantError({
            code: "tool-step-limit",
            message: `Stopped after ${maxToolSteps} tool round trips`,
          });
        }
        send({ type: "tools-started" });
        await raceAbort({
          promise: Promise.all(callIds.map(resolveCall)),
          signal,
        });
      }
      const turn = getTurn();
      if (!turn) return reportStopped({ startTime });
      const latencyMs = Date.now() - startTime;
      const message = toAssistantMessage({ turn, status: "complete" });
      const generated: AssistantSdkEventPayload = {
        name: "Assistant Response Generated",
        model,
        latency_ms: latencyMs,
        time_to_first_token_ms: firstTokenAt
          ? firstTokenAt - startTime
          : latencyMs,
        skills_used: getSkillsUsed(turn),
        tool_call_count: turn.toolCalls.size,
        source_count: message.sources.length,
        verified_answer: Boolean(message.verifiedAnswer),
      };
      return finishAndReport({ payload: generated, status: "complete" });
    } catch (error) {
      if (signal.aborted) return reportStopped({ startTime });
      const assistantError = toAssistantError({ error, signal });
      return finishAndReport({
        payload: makeResponseFailed(assistantError),
        status: "failed",
        error: assistantError,
      });
    }
  }

  emit(makePromptSubmitted({ input, source, isRetry }));
  internals.logger.debug("Assistant turn started", { messageId, threadId });

  /** A call rejected while its round streams is owed its reason, unless a data policy keeps it in this turn. */
  function withRejections(state: LedgerState): LedgerState {
    return {
      ...state,
      owed: state.owed.map(([callId, owed]): LedgerState["owed"][number] => {
        const rejection = rejections.get(callId);
        return rejection && !hasDataPolicy.has(callId)
          ? [callId, { ...owed, output: rejection }]
          : [callId, owed];
      }),
    };
  }

  /** A rejection reason is tool output, so a tool's data policy keeps it in this turn. */
  function fulfilRejection(callId: string, rejection: InputItem) {
    ledger.fulfil(callId, rejection, {
      isTurnScoped: hasDataPolicy.has(callId),
    });
  }

  function reject(call: ToolCall, reason?: string) {
    const rejection = rejectionFor(call.id, reason);
    rejections.set(call.id, rejection);
    fulfilRejection(call.id, rejection);
    finishToolCall(call.id, { status: "rejected" });
    decisionFor(call.id).resolve({ type: "reject", reason });
  }

  return {
    // Deferred so a stop from the prompt event's handler can reach the turn first.
    done: Promise.resolve().then(run),
    stop: () => controller.abort(),
    getUnsettledRound() {
      const responseId = isStreaming ? getTurn()?.rounds.at(-1)?.id : undefined;
      if (!store || !responseId || !exportKeptLedger) return undefined;
      return {
        responseId,
        context: settings.context,
        isUncountedPrompt: countsTowardLimit && !isPromptCounted,
        ledger: withRejections(exportKeptLedger()),
      };
    },
    interrupt() {
      for (const call of getTurn()?.toolCalls.values() ?? []) {
        if (call.status === "pending-approval")
          reject(call, INTERRUPTED_REASON);
      }
      controller.abort();
    },
    respondToApproval(toolCallId, decision) {
      const call = getToolCall(toolCallId);
      if (call?.status !== "pending-approval") return;
      // Applied before the event, so a handler that sends a new message finds the call decided.
      if (decision.type === "reject") {
        reject(call, decision.reason);
      } else {
        updateToolCall(toolCallId, { status: "running" });
        decisionFor(toolCallId).resolve(decision);
      }
      emit({
        name: "Assistant Tool Approval Decided",
        tool_name: call.name,
        tool_source: call.source,
        server_name: call.serverName,
        decision: decision.type,
      });
    },
  };
}
