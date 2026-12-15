import {
  AGENT_MODEL_LATEST,
  DEFAULT_ENTRYPOINT,
  type SearchContentFilters,
} from "@mongodb-js/assistant-protocol";
import { z } from "zod";
import {
  getClientInternals,
  type AssistantClient,
  type Feedback,
  type PrivacyOptions,
  type Skill,
  type SkillScope,
} from "./client.js";
import {
  createConversationState,
  reduceConversation,
  toSnapshot,
  type AssistantSnapshot,
  type ConversationEvent,
  type ConversationState,
} from "./conversationState.js";
import { raceAbort } from "./abort.js";
import { AssistantError, toAssistantError } from "./errors.js";
import type { AssistantUiEventPayload } from "./events.js";
import {
  checkpointHistory,
  createHistory,
  isLedgerEmpty,
  rewindHistory,
  type History,
  type HistoryCheckpoint,
} from "./history.js";
import { makeMessageId, makeThreadId } from "./ids.js";
import type { LedgerState } from "./inputLedger.js";
import type { McpServerConfig } from "./mcp.js";
import {
  getMessageText,
  type ApprovalDecision,
  type AssistantMessage,
  type MessagePart,
  type PromptSource,
} from "./messages.js";
import { SerializedConversationSchema } from "./restoreSchema.js";
import { createStore } from "./store.js";
import type { ApprovalPolicy, AssistantTool } from "./tools.js";
import { reportUnsentTurn, startTurn, type TurnHandle } from "./turnRunner.js";

const DEFAULT_MAX_TOOL_STEPS = 10;
const SERIALIZED_VERSION = 1;

export interface AssistantOptions<Metadata = unknown> {
  /** `Metadata` is typed from the client. */
  client: AssistantClient<Metadata>;
  /** Default 'mongodb-agent-latest'. */
  model?: string;
  /** Default 'prompt-response'. */
  entrypoint?: string;
  approvals?: ApprovalPolicy;
  /** `store` is fixed per conversation; the rest are defaults a turn can override. */
  privacy?: PrivacyOptions;
  skills?: SkillScope;
  searchContent?: SearchContentFilters;
  /** Client tool round trips per user turn. Default 10. */
  maxToolSteps?: number;
  initialState?: SerializedConversation<Metadata>;
  /** Runs before each user turn. Return what the turn sends, or false to cancel it. */
  prepareTurn?: (
    turn: PendingTurn<NoInfer<Metadata>>
  ) =>
    | PreparedTurn<NoInfer<Metadata>>
    | false
    | Promise<PreparedTurn<NoInfer<Metadata>> | false>;
}

export interface PendingTurn<Metadata = unknown> {
  readonly input: SendMessageInput<Metadata>;
  /** True when `retry()` resends the latest message. */
  readonly isRetry: boolean;
  /** Aborts if the turn is stopped or replaced while preparing. */
  readonly signal: AbortSignal;
}

/** What one user turn sends, built from host state each turn. */
export interface PreparedTurn<Metadata = unknown> {
  /** `SendMessageInput.instructions` replaces this for one message. */
  instructions?: string;
  tools?: readonly AssistantTool<unknown, unknown, Metadata>[];
  mcpServers?: readonly McpServerConfig<Metadata>[];
  /** Sent as a developer message when it differs from the last one sent. */
  context?: string;
  /**
    Kept on the user message, its reply and its tool calls; reused by
    `retry()`; never sent. `SendMessageInput.metadata` wins.
   */
  metadata?: Metadata;
  /** Merged over `AssistantOptions.privacy`. */
  privacy?: Omit<PrivacyOptions, "store" | "storeFeedbackComments">;
}

export interface SendMessageInput<Metadata = unknown> {
  text: string;
  /** Default 'typed', or 'skill' when skills is set. */
  source?: PromptSource;
  /** Shown in the transcript instead of text. */
  displayText?: string;
  /** The entry point this message came from. Reported in telemetry. */
  entryPointId?: string;
  /** The starter prompt this message came from. Reported in telemetry. */
  suggestedPromptId?: string;
  /** Forced for this turn. Sent as <skill> tags; not shown in the transcript. */
  skills?: readonly string[];
  /** Replaces instructions for this turn only. */
  instructions?: string;
  /** Default true. When false the turn neither sees nor joins the history, and is never stored. */
  includeHistory?: boolean;
  /** Wins over `PreparedTurn.metadata`. */
  metadata?: Metadata;
  /** Asks the user to approve sending this message, e.g. when it shares query data. */
  confirmation?: { message: string };
}

/**
  How a `sendMessage` or `retry` ended. `cancelled`: `prepareTurn`
  returned false, the confirmation was rejected, or there was nothing the
  retry could replace. `superseded`: a later send, `retry()` or
  `newConversation()` replaced it. A failure's error is in the snapshot.
 */
export type SendOutcome =
  | "complete"
  | "stopped"
  | "failed"
  | "cancelled"
  | "superseded";

/** What `retry` resends, and the history to rewind to first. */
interface LastTurn<Metadata> {
  readonly userMessageId: string;
  readonly input: SendMessageInput<Metadata>;
  readonly checkpoint: HistoryCheckpoint;
}

/** The latest turn a retry replaces once its preparation succeeds. */
interface Replacement {
  readonly checkpoint?: HistoryCheckpoint;
}

/** What continues the conversation on the server. */
interface ResumeState<Metadata> {
  readonly store: boolean;
  readonly previousResponseId?: string;
  readonly lastSentContext?: string;
  readonly storedUserMessages: number;
  readonly ledger: LedgerState;
  readonly lastTurn?: LastTurn<Metadata>;
}

/** Opaque. Persist it as JSON and pass it back as initialState. */
export interface SerializedConversation<Metadata = unknown> {
  readonly version: typeof SERIALIZED_VERSION;
  readonly threadId: string;
  readonly messages: readonly AssistantMessage<Metadata>[];
  /** Other resume state. Internal to the SDK and may change between versions. */
  readonly resume?: unknown;
}

export interface Assistant<Metadata = unknown> {
  getSnapshot(): AssistantSnapshot<Metadata>;
  /** Compatible with React's `useSyncExternalStore`. */
  subscribe(listener: () => void): () => void;
  /**
    Resolves when the turn ends; failures land in the snapshot. A send
    during a turn replaces it and rejects its pending approvals.
   */
  sendMessage(input: string | SendMessageInput<Metadata>): Promise<SendOutcome>;
  /** Decides a tool call, or a message waiting for its confirmation. */
  respondToApproval(id: string, decision: ApprovalDecision): void;
  stop(): void;
  /** Resends the latest user message and replaces its answer. */
  retry(): Promise<SendOutcome>;
  newConversation(): void;
  /** One submission per message. */
  submitFeedback(messageId: string, feedback: Feedback): Promise<void>;
  listSkills(options?: { signal?: AbortSignal }): Promise<readonly Skill[]>;
  /**
    Emits a UI event through the client's onEvent, adding the shared fields.
    Pass `messageId` for events about one message to add its response ID and metadata.
   */
  track(event: AssistantUiEventPayload, options?: { messageId?: string }): void;
  exportState(): SerializedConversation<Metadata>;
  dispose(): Promise<void>;
}

/** What a send resends, and the latest turn it replaces. */
interface PendingSend<Metadata> {
  readonly input: SendMessageInput<Metadata>;
  readonly replaced?: Replacement;
  readonly isRetry: boolean;
}

/** One `sendMessage` or `retry`, from confirmation through its turn. */
interface Send<Metadata> {
  readonly controller: AbortController;
  /** Set while `prepareTurn` runs, before the user message is added. */
  preparing?: PendingSend<Metadata>;
  done: Promise<SendOutcome>;
  /** Why the send was cancelled before its turn ended on its own. */
  endedBy?: "stopped" | "superseded";
  confirmation?: {
    readonly messageId: string;
    readonly decide: (decision: ApprovalDecision) => void;
  };
  turn?: TurnHandle;
}

function makeUserMessage<Metadata>({
  input,
  source,
}: {
  input: SendMessageInput<Metadata>;
  source: PromptSource;
}): AssistantMessage<Metadata> {
  return {
    id: makeMessageId(),
    role: "user",
    createdAt: new Date().toISOString(),
    status: "complete",
    parts: [{ type: "text", text: input.text }],
    displayText: input.displayText,
    source,
    sources: [],
    promotions: [],
    followUps: [],
    confirmation: input.confirmation && {
      message: input.confirmation.message,
      status: "pending",
    },
    metadata: input.metadata,
  };
}

type ToolCallPart = Extract<MessagePart, { type: "tool-call" }>;

function cancelUnfinishedCall(part: ToolCallPart): ToolCallPart {
  const { status } = part.toolCall;
  return status === "running" || status === "pending-approval"
    ? { ...part, toolCall: { ...part.toolCall, status: "cancelled" } }
    : part;
}

/**
  What a restored conversation shows for work that was still in
  progress when it was exported: nothing can resume it.
 */
function toRestorableMessage<Metadata>(
  message: AssistantMessage<Metadata>
): AssistantMessage<Metadata> {
  const { confirmation } = message;
  return {
    ...message,
    status: message.status === "streaming" ? "stopped" : message.status,
    parts: message.parts.map((part) => {
      if (part.type === "tool-call") return cancelUnfinishedCall(part);
      if (part.type === "skill") return { ...part, status: "complete" };
      return part;
    }),
    confirmation:
      confirmation?.status === "pending"
        ? { ...confirmation, status: "rejected" }
        : confirmation,
  };
}

/** Rebuilds the input of a message from state saved without `lastTurn`. */
function toSendMessageInput<Metadata>(
  message: AssistantMessage<Metadata>
): SendMessageInput<Metadata> {
  return {
    text: getMessageText(message),
    displayText: message.displayText,
    source: message.source,
  };
}

/** What a resend repeats: the message is already confirmed. */
function withoutConfirmation<Metadata>({
  confirmation: _confirmation,
  ...input
}: SendMessageInput<Metadata>): SendMessageInput<Metadata> {
  return input;
}

/** A user who never responds rejects instead of leaving the turn hanging forever. */
export const CONFIRMATION_TIMEOUT_MS = 10 * 60_000;

/** Resolves with the user's decision, or a rejection if the send is aborted or times out. */
function waitForConfirmation<Metadata>({
  send,
  messageId,
}: {
  send: Send<Metadata>;
  messageId: string;
}): Promise<ApprovalDecision> {
  const decision = new Promise<ApprovalDecision>((resolve) => {
    send.confirmation = { messageId, decide: resolve };
  });
  return raceAbort({
    promise: decision,
    signal: send.controller.signal,
    timeout: {
      ms: CONFIRMATION_TIMEOUT_MS,
      error: () =>
        new Error(`Confirmation timed out after ${CONFIRMATION_TIMEOUT_MS} ms`),
    },
  }).catch((): ApprovalDecision => ({ type: "reject" }));
}

function assertRestorable<Metadata>(
  initialState: SerializedConversation<Metadata>
): asserts initialState is SerializedConversation<Metadata> & {
  resume?: ResumeState<Metadata>;
} {
  const restored = SerializedConversationSchema.safeParse(initialState);
  if (!restored.success) {
    throw new Error(`Invalid initialState: ${z.prettifyError(restored.error)}`);
  }
  if (restored.data.version !== SERIALIZED_VERSION) {
    throw new Error(
      `Unsupported conversation version ${restored.data.version}.`
    );
  }
}

/**
  Owns one conversation at a time. What the user sees changes only
  through `reduceConversation`; each turn is prepared here and runs in
  `startTurn`, and `History` holds what the server has seen.
 */
export function createAssistant<Metadata = unknown>({
  client,
  initialState,
  prepareTurn,
  ...options
}: AssistantOptions<Metadata>): Assistant<Metadata> {
  const internals = getClientInternals(client);
  const entrypoint = options.entrypoint ?? DEFAULT_ENTRYPOINT;
  if (initialState) assertRestorable(initialState);

  const maxToolSteps = options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS;
  if (!Number.isInteger(maxToolSteps) || maxToolSteps < 0) {
    throw new Error("maxToolSteps must be a non-negative integer.");
  }

  const resume = initialState?.resume;
  const defaultStore = options.privacy?.store ?? false;
  const store = resume?.store ?? defaultStore;
  let state: ConversationState<Metadata> = createConversationState({
    threadId: initialState?.threadId ?? makeThreadId(),
    store,
    messages: initialState?.messages.map(toRestorableMessage),
    storedUserMessages: resume?.storedUserMessages,
  });
  let history: History = createHistory({
    store,
    ledger: resume?.ledger,
    previousResponseId: resume?.previousResponseId,
    lastSentContext: resume?.lastSentContext,
  });
  let lastTurn: LastTurn<Metadata> | undefined = resume?.lastTurn;
  let active: Send<Metadata> | undefined;
  let sendCount = 0;
  /** What a send that was waiting for the previous turn to end resolves with once it is invalidated. */
  let invalidatedOutcome: SendOutcome = "superseded";
  let isDisposed = false;
  const feedbackInFlight = new Set<string>();

  const snapshots = createStore<AssistantSnapshot<Metadata>>({
    initial: toSnapshot(state),
    onListenerError: (error) =>
      internals.logger.error("A snapshot listener failed", { error }),
  });
  const replaceState = (next: ConversationState<Metadata>) => {
    if (next === state) return;
    state = next;
    snapshots.set(toSnapshot(next));
  };
  const dispatch = (event: ConversationEvent<Metadata>) =>
    replaceState(reduceConversation({ state, event }));

  function assertUsable() {
    if (isDisposed) throw new Error("This assistant was disposed.");
  }

  /**
    `stop` ends the turn as stopped. `interrupt` also tells the model
    that pending approvals were skipped for a new message. `replace`
    stops it for a retry or a new conversation.
   */
  type CancelReason = "stop" | "interrupt" | "replace";

  function cancel(send: Send<Metadata>, reason: CancelReason) {
    send.endedBy ??= reason === "stop" ? "stopped" : "superseded";
    if (reason === "interrupt") send.turn?.interrupt();
    else send.turn?.stop();
    send.controller.abort();
  }

  async function endActiveSend(reason: CancelReason) {
    const send = active;
    if (!send) return;
    cancel(send, reason);
    await send.done;
  }

  /** Invalidates any send waiting for the active one to end. Returns the new send ID. */
  function invalidateWaitingSends(outcome: SendOutcome): number {
    invalidatedOutcome = outcome;
    return ++sendCount;
  }

  /**
    Adds the user message and its answer, and remembers what `retry`
    resends. A retry first removes the turn it replaces.
   */
  function beginTurn({
    input,
    userMessage,
    replaced,
  }: {
    input: SendMessageInput<Metadata>;
    userMessage: AssistantMessage<Metadata>;
    replaced?: Replacement;
  }): string {
    if (replaced) {
      if (replaced.checkpoint) {
        rewindHistory({ history, checkpoint: replaced.checkpoint });
      }
      dispatch({ type: "latest-turn-removed" });
    }
    const messageId = makeMessageId();
    lastTurn = {
      userMessageId: userMessage.id,
      input: { ...withoutConfirmation(input), metadata: userMessage.metadata },
      checkpoint: checkpointHistory(history),
    };
    dispatch({
      type: "turn-started",
      userMessage,
      messageId,
      createdAt: new Date().toISOString(),
    });
    return messageId;
  }

  function startPreparedTurn({
    send,
    input,
    source,
    isRetry,
    userMessage,
    prepared,
    replaced,
  }: {
    send: Send<Metadata>;
    input: SendMessageInput<Metadata>;
    source: PromptSource;
    isRetry: boolean;
    userMessage: AssistantMessage<Metadata>;
    prepared: PreparedTurn<Metadata>;
    replaced?: Replacement;
  }) {
    const messageId = beginTurn({ input, userMessage, replaced });
    const isIsolated = input.includeHistory === false;
    // A stored request always joins the server's conversation, so an isolated turn is stateless.
    const store = state.store && !isIsolated;
    send.turn = startTurn({
      messageId,
      threadId: state.threadId,
      history: isIsolated ? createHistory({ store }) : history,
      countsTowardLimit: store,
      input,
      source,
      isRetry,
      messageMetadata: userMessage.metadata,
      settings: {
        model: options.model ?? AGENT_MODEL_LATEST,
        entrypoint,
        instructions: prepared.instructions,
        context: prepared.context,
        tools: prepared.tools,
        mcpServers: prepared.mcpServers,
        approvals: options.approvals,
        privacy: {
          ...options.privacy,
          ...prepared.privacy,
          store,
        },
        skills: options.skills,
        searchContent: options.searchContent,
        maxToolSteps,
      },
      internals,
      dispatch,
      getTurn: () =>
        state.turn?.messageId === messageId ? state.turn : undefined,
    });
    // A host callback can stop the turn while `startTurn` runs.
    if (send.endedBy) send.turn.stop();
    return send.turn.done;
  }

  /** Confirms, prepares and runs one turn. */
  async function runSend({
    send,
    pending,
  }: {
    send: Send<Metadata>;
    pending: PendingSend<Metadata>;
  }): Promise<SendOutcome> {
    const { input, replaced, isRetry } = pending;
    const { signal } = send.controller;
    const endedEarly = (): SendOutcome => send.endedBy ?? "cancelled";
    // Late events from a send that a new conversation replaced are dropped.
    const dispatchIfCurrent = (event: ConversationEvent<Metadata>) => {
      if (active === send) dispatch(event);
    };
    const source = input.source ?? (input.skills?.length ? "skill" : "typed");
    let userMessage = makeUserMessage({ input, source });
    const { confirmation } = userMessage;

    if (confirmation) {
      dispatchIfCurrent({ type: "message-added", message: userMessage });
      const decision = await waitForConfirmation({
        send,
        messageId: userMessage.id,
      });
      send.confirmation = undefined;
      const status = decision.type === "approve" ? "approved" : "rejected";
      userMessage = {
        ...userMessage,
        confirmation: { ...confirmation, status },
      };
      dispatchIfCurrent({
        type: "confirmation-decided",
        messageId: userMessage.id,
        status,
      });
      if (status === "rejected") return endedEarly();
    }

    const cancelPreparation = () => {
      dispatchIfCurrent({ type: "preparing", isPreparing: false });
      if (confirmation) {
        dispatchIfCurrent({
          type: "message-removed",
          messageId: userMessage.id,
        });
      }
    };
    let prepared: PreparedTurn<Metadata> | false = {};
    if (prepareTurn) {
      dispatchIfCurrent({ type: "preparing", isPreparing: true });
      send.preparing = { ...pending, input: withoutConfirmation(input) };
      try {
        prepared = await raceAbort({
          promise: Promise.resolve(prepareTurn({ input, isRetry, signal })),
          signal,
        });
      } catch (error) {
        send.preparing = undefined;
        if (signal.aborted || active !== send) {
          cancelPreparation();
          return endedEarly();
        }
        const assistantError = toAssistantError({ error });
        internals.logger.warn("prepareTurn failed", {
          code: assistantError.code,
        });
        const messageId = beginTurn({ input, userMessage, replaced });
        reportUnsentTurn({
          internals,
          context: { entrypoint, threadId: state.threadId },
          input,
          source,
          isRetry,
          messageMetadata: userMessage.metadata,
          error: assistantError,
          finish: () =>
            dispatch({
              type: "turn-finished",
              messageId,
              status: "failed",
              error: assistantError,
            }),
        });
        return "failed";
      }
    }
    send.preparing = undefined;
    if (signal.aborted || prepared === false) {
      cancelPreparation();
      return endedEarly();
    }
    userMessage = {
      ...userMessage,
      metadata: input.metadata ?? prepared.metadata,
    };
    const status = await startPreparedTurn({
      send,
      input,
      source,
      isRetry,
      userMessage,
      prepared,
      replaced,
    });
    return status === "complete" ? status : send.endedBy ?? status;
  }

  /**
    Ends the active send, then starts this one unless another call
    replaced it while it waited. `getInput` runs once the previous turn
    has ended and returns what to send, or undefined to send nothing.
   */
  async function sendTurn({
    getInput,
    reason,
  }: {
    getInput: () => PendingSend<Metadata> | undefined;
    reason: Exclude<CancelReason, "stop">;
  }): Promise<SendOutcome> {
    assertUsable();
    const sendId = invalidateWaitingSends("superseded");
    if (active) {
      await endActiveSend(reason);
      if (sendId !== sendCount || isDisposed) return invalidatedOutcome;
    }
    const pending = getInput();
    if (!pending) return "cancelled";
    let settle: (outcome: Promise<SendOutcome>) => void = () => undefined;
    // Set `done` before `runSend` so a host callback that replaces this send waits for it.
    const next: Send<Metadata> = {
      controller: new AbortController(),
      done: new Promise<SendOutcome>((resolve) => {
        settle = resolve;
      }),
    };
    active = next;
    settle(
      runSend({ send: next, pending }).finally(() => {
        if (active === next) active = undefined;
      })
    );
    return next.done;
  }

  return {
    getSnapshot: snapshots.get,
    subscribe: snapshots.subscribe,
    sendMessage: (rawInput) =>
      sendTurn({
        getInput: () => ({
          input: typeof rawInput === "string" ? { text: rawInput } : rawInput,
          isRetry: false,
        }),
        reason: "interrupt",
      }),
    respondToApproval(id, decision) {
      if (active?.confirmation?.messageId === id) {
        active.confirmation.decide(decision);
        return;
      }
      active?.turn?.respondToApproval(id, decision);
    },
    stop() {
      invalidateWaitingSends("stopped");
      if (active) cancel(active, "stop");
    },
    retry: () => {
      // A message still preparing hasn't started its turn, so it is the one to resend.
      const preparing = active?.preparing;
      return sendTurn({
        getInput: () => {
          if (preparing) return { ...preparing, isRetry: true };
          const userMessage = state.messages.findLast(
            ({ role }) => role === "user"
          );
          if (!userMessage || userMessage.confirmation?.status === "rejected") {
            return undefined;
          }
          const turn =
            lastTurn?.userMessageId === userMessage.id ? lastTurn : undefined;
          // Without its checkpoint, a stateless history can't drop the turn it replaces.
          if (!turn && !history.store && !isLedgerEmpty(history)) {
            return undefined;
          }
          return {
            input: {
              ...(turn?.input ?? toSendMessageInput(userMessage)),
              metadata: userMessage.metadata,
            },
            replaced: { checkpoint: turn?.checkpoint },
            isRetry: true,
          };
        },
        reason: "replace",
      });
    },
    newConversation() {
      assertUsable();
      invalidateWaitingSends("superseded");
      if (active) cancel(active, "replace");
      active = undefined;
      lastTurn = undefined;
      const messageCount = toSnapshot(state).messages.length;
      history = createHistory({ store: defaultStore });
      replaceState(
        createConversationState({
          threadId: makeThreadId(),
          store: defaultStore,
        })
      );
      internals.emit(
        { name: "Assistant New Chat Started", message_count: messageCount },
        { entrypoint, threadId: state.threadId }
      );
    },
    async submitFeedback(messageId, feedback) {
      assertUsable();
      const message = state.messages.find(({ id }) => id === messageId);
      if (!message?.responseId) {
        throw new AssistantError({
          code: "bad-request",
          message: `Message ${messageId} has no response to give feedback on.`,
        });
      }
      if (message.feedback || feedbackInFlight.has(messageId)) {
        throw new AssistantError({
          code: "bad-request",
          message: `Feedback was already submitted for message ${messageId}.`,
        });
      }
      const submitted = { ...feedback };
      feedbackInFlight.add(messageId);
      try {
        await internals.submitFeedback({
          responseId: message.responseId,
          feedback: submitted,
          threadId: state.threadId,
          entrypoint,
          storeComment: options.privacy?.storeFeedbackComments ?? true,
          messageMetadata: message.metadata,
          onSubmitted: () =>
            dispatch({
              type: "feedback-submitted",
              messageId,
              feedback: {
                rating: submitted.rating,
                hasComment: Boolean(submitted.comment),
              },
            }),
        });
      } finally {
        feedbackInFlight.delete(messageId);
      }
    },
    async listSkills(listOptions) {
      assertUsable();
      const skills = await client.listSkills(listOptions);
      const enabled = options.skills?.enabled;
      return enabled
        ? skills.filter(({ name }) => enabled.includes(name))
        : skills;
    },
    track(event, { messageId } = {}) {
      // UI teardown can still report events, so this doesn't throw.
      if (isDisposed) return;
      const message =
        messageId === undefined
          ? undefined
          : snapshots.get().messages.find(({ id }) => id === messageId);
      internals.emit(
        event,
        {
          entrypoint,
          threadId: state.threadId,
          responseId: message?.responseId,
        },
        message?.metadata
      );
    },
    exportState() {
      const unsettled = active?.turn?.getUnsettledRound();
      return {
        version: SERIALIZED_VERSION,
        threadId: state.threadId,
        messages: toSnapshot(state).messages.map(toRestorableMessage),
        resume: {
          store: state.store,
          previousResponseId:
            unsettled?.responseId ?? history.previousResponseId,
          lastSentContext: unsettled?.context ?? history.lastSentContext,
          storedUserMessages:
            state.storedUserMessages + (unsettled?.isUncountedPrompt ? 1 : 0),
          ledger: unsettled?.ledger ?? history.ledger.exportState(),
          lastTurn,
        },
      };
    },
    async dispose() {
      isDisposed = true;
      invalidateWaitingSends("stopped");
      await endActiveSend("stop");
      snapshots.dispose();
    },
  };
}
