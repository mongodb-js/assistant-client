import type { ResponseStreamEvent } from "@mongodb-js/assistant-protocol";
import {
  EMPTY_RESPONSE,
  applyResponseEvent,
  getSkillsUsed as getResponseSkillsUsed,
  type ResponseState,
} from "./accumulator.js";
import type { AssistantError } from "./errors.js";
import type {
  AssistantMessage,
  MessagePart,
  Promotion,
  SourceLink,
  ToolCallResult,
  ToolCall,
} from "./messages.js";

/** The server rejects a stored conversation's 51st user message. */
export const MAX_STORED_USER_MESSAGES = 50;

export type AssistantStatus =
  | "idle"
  | "submitted"
  | "streaming"
  | "awaiting-approval"
  | "running-tools"
  | "error";

export interface AssistantSnapshot<Metadata = unknown> {
  readonly threadId: string;
  readonly status: AssistantStatus;
  readonly messages: readonly AssistantMessage<Metadata>[];
  readonly pendingApprovals: readonly ToolCall[];
  readonly error?: AssistantError;
  /** True at 50 stored user messages. Unstored conversations drop the oldest turns instead. */
  readonly conversationFull: boolean;
}

/** The assistant message of the running turn. */
export interface TurnState<Metadata = unknown> {
  readonly messageId: string;
  readonly createdAt: string;
  /** Inherited from the user message. */
  readonly metadata?: Metadata;
  readonly phase: "submitted" | "streaming" | "tools";
  /** One per request; tool round trips add more. */
  readonly rounds: readonly ResponseState[];
  readonly toolCalls: ReadonlyMap<string, ToolCall>;
}

/** Everything the snapshot shows. Changed only by `reduceConversation`; `newConversation` replaces it. */
export interface ConversationState<Metadata = unknown> {
  readonly threadId: string;
  readonly store: boolean;
  /** Finished messages. The running turn's message lives in `turn`. */
  readonly messages: readonly AssistantMessage<Metadata>[];
  readonly storedUserMessages: number;
  readonly error?: AssistantError;
  /** `prepareTurn` is running; no message has been added for it yet. */
  readonly isPreparing: boolean;
  readonly turn?: TurnState<Metadata>;
}

export type TurnEvent =
  /** A request was sent. */
  | { type: "round-started" }
  /** The server accepted a prompt that counts toward the stored limit. */
  | { type: "prompt-stored" }
  | { type: "stream-event"; event: ResponseStreamEvent }
  | { type: "tool-call-added"; toolCall: ToolCall }
  | {
      type: "tool-call-updated";
      toolCallId: string;
      patch: Partial<Omit<ToolCall, "id">>;
    }
  /** The round's tool calls are running. */
  | { type: "tools-started" }
  /**
    A tool that kept running after its turn stopped finished while the
    server was still owed its output, so the result reaches the model.
    Updates the call, which the finished message shows as cancelled.
   */
  | {
      type: "tool-call-settled";
      toolCallId: string;
      patch: ToolCallResult;
    }
  | {
      type: "turn-finished";
      status: "complete" | "stopped" | "failed";
      error?: AssistantError;
    };

export type ConversationEvent<Metadata = unknown> =
  | { type: "preparing"; isPreparing: boolean }
  /** A user message that waits for its confirmation before anything is sent. */
  | { type: "message-added"; message: AssistantMessage<Metadata> }
  | {
      type: "confirmation-decided";
      messageId: string;
      status: "approved" | "rejected";
    }
  | { type: "message-removed"; messageId: string }
  /** Adds the user message, or replaces it when it was added for confirmation. */
  | {
      type: "turn-started";
      userMessage: AssistantMessage<Metadata>;
      messageId: string;
      createdAt: string;
    }
  /** Ignored unless `messageId` is the running turn, so late events from a stopped turn are harmless. */
  | (TurnEvent & { messageId: string })
  /** Retry removes the latest user message and its answer. */
  | { type: "latest-turn-removed" }
  | {
      type: "feedback-submitted";
      messageId: string;
      feedback: { rating: boolean; hasComment: boolean };
    };

export function createConversationState<Metadata>({
  threadId,
  store,
  messages = [],
  storedUserMessages = 0,
}: {
  threadId: string;
  store: boolean;
  messages?: readonly AssistantMessage<Metadata>[];
  storedUserMessages?: number;
}): ConversationState<Metadata> {
  return { threadId, store, messages, storedUserMessages, isPreparing: false };
}

type RunningTurnEvent = Exclude<
  TurnEvent,
  { type: "prompt-stored" | "turn-finished" | "tool-call-settled" }
>;

/** Changes to the running turn that leave the rest of the conversation alone. */
function reduceTurn<Metadata>(
  turn: TurnState<Metadata>,
  event: RunningTurnEvent
): TurnState<Metadata> {
  switch (event.type) {
    case "round-started":
      return {
        ...turn,
        phase: "submitted",
        rounds: [...turn.rounds, EMPTY_RESPONSE],
      };
    case "stream-event":
      return {
        ...turn,
        phase: "streaming",
        rounds: turn.rounds.map((round, index) =>
          index === turn.rounds.length - 1
            ? applyResponseEvent({ state: round, event: event.event })
            : round
        ),
      };
    case "tool-call-added":
      return turn.toolCalls.has(event.toolCall.id)
        ? turn
        : {
            ...turn,
            toolCalls: new Map(turn.toolCalls).set(
              event.toolCall.id,
              event.toolCall
            ),
          };
    case "tool-call-updated": {
      const call = turn.toolCalls.get(event.toolCallId);
      return call
        ? {
            ...turn,
            toolCalls: new Map(turn.toolCalls).set(call.id, {
              ...call,
              ...event.patch,
            }),
          }
        : turn;
    }
    case "tools-started":
      return { ...turn, phase: "tools" };
  }
}

function finishTurn<Metadata>(
  state: ConversationState<Metadata> & { turn: TurnState<Metadata> },
  { status, error }: Extract<TurnEvent, { type: "turn-finished" }>
): ConversationState<Metadata> {
  return {
    ...state,
    turn: undefined,
    messages: [
      ...state.messages,
      toAssistantMessage({ turn: state.turn, status }),
    ],
    error,
    storedUserMessages:
      error?.code === "conversation-limit"
        ? Math.max(state.storedUserMessages, MAX_STORED_USER_MESSAGES)
        : state.storedUserMessages,
  };
}

function settleToolCall<Metadata>(
  state: ConversationState<Metadata>,
  {
    messageId,
    toolCallId,
    patch,
  }: Extract<TurnEvent, { type: "tool-call-settled" }> & { messageId: string }
): ConversationState<Metadata> {
  const settle = (part: MessagePart): MessagePart =>
    part.type === "tool-call" &&
    part.toolCall.id === toolCallId &&
    part.toolCall.status === "cancelled"
      ? { ...part, toolCall: { ...part.toolCall, ...patch } }
      : part;
  return {
    ...state,
    messages: state.messages.map((message) =>
      message.id === messageId
        ? { ...message, parts: message.parts.map(settle) }
        : message
    ),
  };
}

export function reduceConversation<Metadata>({
  state,
  event,
}: {
  state: ConversationState<Metadata>;
  event: ConversationEvent<Metadata>;
}): ConversationState<Metadata> {
  switch (event.type) {
    case "preparing":
      return {
        ...state,
        isPreparing: event.isPreparing,
      };
    case "message-added":
      return {
        ...state,
        messages: [...state.messages, event.message],
        error: undefined,
      };
    case "confirmation-decided":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === event.messageId && message.confirmation
            ? {
                ...message,
                confirmation: { ...message.confirmation, status: event.status },
              }
            : message
        ),
      };
    case "message-removed":
      return {
        ...state,
        messages: state.messages.filter(({ id }) => id !== event.messageId),
      };
    case "turn-started":
      return {
        ...state,
        messages: [
          ...state.messages.filter(({ id }) => id !== event.userMessage.id),
          event.userMessage,
        ],
        isPreparing: false,
        error: undefined,
        turn: {
          messageId: event.messageId,
          createdAt: event.createdAt,
          metadata: event.userMessage.metadata,
          phase: "submitted",
          rounds: [],
          toolCalls: new Map(),
        },
      };
    case "latest-turn-removed": {
      const index = state.messages.findLastIndex(({ role }) => role === "user");
      return index === -1
        ? state
        : { ...state, messages: state.messages.slice(0, index) };
    }
    case "feedback-submitted":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === event.messageId
            ? { ...message, feedback: event.feedback }
            : message
        ),
      };
  }
  if (event.type === "tool-call-settled") return settleToolCall(state, event);
  const { turn } = state;
  if (turn?.messageId !== event.messageId) return state;
  if (event.type === "turn-finished")
    return finishTurn({ ...state, turn }, event);
  if (event.type === "prompt-stored") {
    return { ...state, storedUserMessages: state.storedUserMessages + 1 };
  }
  return { ...state, turn: reduceTurn(turn, event) };
}

export function toSnapshot<Metadata>(
  state: ConversationState<Metadata>
): AssistantSnapshot<Metadata> {
  const { turn } = state;
  const pendingApprovals = turn
    ? [...turn.toolCalls.values()].filter(
        ({ status }) => status === "pending-approval"
      )
    : [];
  return {
    threadId: state.threadId,
    status: getStatus({
      state,
      hasPendingApprovals: pendingApprovals.length > 0,
    }),
    messages: turn
      ? [...state.messages, toAssistantMessage({ turn, status: "streaming" })]
      : state.messages,
    pendingApprovals,
    // A turn that is cancelled while preparing keeps the error it replaced.
    error: state.isPreparing ? undefined : state.error,
    conversationFull:
      state.store && state.storedUserMessages >= MAX_STORED_USER_MESSAGES,
  };
}

function getStatus({
  state: { turn, error, isPreparing, messages },
  hasPendingApprovals,
}: {
  state: ConversationState<unknown>;
  hasPendingApprovals: boolean;
}): AssistantStatus {
  if (!turn) {
    if (isPreparing) return "submitted";
    if (messages.some(isAwaitingConfirmation)) return "awaiting-approval";
    return error ? "error" : "idle";
  }
  if (turn.phase !== "tools") return turn.phase;
  return hasPendingApprovals ? "awaiting-approval" : "running-tools";
}

function isAwaitingConfirmation({
  confirmation,
}: AssistantMessage<unknown>): boolean {
  return confirmation?.status === "pending";
}

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const value = key(item);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function toMessageParts(
  turn: TurnState<unknown>,
  isFinal: boolean
): MessagePart[] {
  const seenCalls = new Set<string>();
  return turn.rounds.flatMap((round) =>
    round.parts.flatMap((part): MessagePart[] => {
      switch (part.type) {
        case "text":
          return [{ type: "text", text: part.text }];
        case "skill":
          return [
            {
              type: "skill",
              name: part.name,
              url: part.url,
              status: isFinal ? "complete" : part.status,
            },
          ];
        case "call": {
          const toolCall = turn.toolCalls.get(part.call.callId);
          if (!toolCall || seenCalls.has(toolCall.id)) return [];
          seenCalls.add(toolCall.id);
          return [{ type: "tool-call", toolCall }];
        }
      }
    })
  );
}

export function toAssistantMessage<Metadata>({
  turn,
  status,
}: {
  turn: TurnState<Metadata>;
  status: AssistantMessage["status"];
}): AssistantMessage<Metadata> {
  const { rounds } = turn;
  return {
    id: turn.messageId,
    role: "assistant",
    createdAt: turn.createdAt,
    status,
    parts: toMessageParts(turn, status !== "streaming"),
    ...(status === "streaming"
      ? { isWritingText: rounds.at(-1)?.isTextOpen === true }
      : {}),
    responseId: getResponseId(turn),
    sources: uniqueBy<SourceLink>(
      rounds.flatMap(({ sources }) => sources),
      ({ url }) => url
    ),
    promotions: uniqueBy<Promotion>(
      rounds.flatMap(({ promotions }) => promotions),
      ({ id }) => id
    ),
    verifiedAnswer: rounds.findLast(({ verifiedAnswer }) => verifiedAnswer)
      ?.verifiedAnswer,
    followUps: rounds.at(-1)?.followUps ?? [],
    metadata: turn.metadata,
  };
}

export function getResponseId(turn: TurnState<unknown>): string | undefined {
  return turn.rounds.findLast(({ id }) => id)?.id;
}

export function getSkillsUsed(turn: TurnState<unknown>): string[] {
  return [...new Set(turn.rounds.flatMap(getResponseSkillsUsed))];
}
