import {
  SKILL_TOOL_NAME,
  classifyAnnotation,
  type InputItem,
  type OutputItem,
  type OutputTextAnnotation,
  type ResponseStreamEvent,
} from "@mongodb-js/assistant-protocol";
import type { Promotion, SourceLink, VerifiedAnswer } from "./messages.js";

export interface FunctionCall {
  readonly callId: string;
  readonly name: string;
  /** JSON string. */
  readonly arguments: string;
}

/** Built by the SDK from stream events. */
export interface CompletedResponse {
  readonly id: string;
  readonly text: string;
  /** Client tool calls to answer with function_call_output. */
  readonly functionCalls: readonly FunctionCall[];
  readonly sources: readonly SourceLink[];
  readonly promotions: readonly Promotion[];
  readonly skillsUsed: readonly string[];
  readonly verifiedAnswer?: VerifiedAnswer;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

/** A client tool call. Skill calls run on the server and become skill parts. */
export interface ResponseCall {
  callId: string;
  name: string;
  /** Set when the call is done. */
  arguments?: string;
}

export type ResponsePart =
  | { type: "text"; text: string }
  | {
      type: "skill";
      name: string;
      url?: string;
      status: "running" | "complete";
    }
  | { type: "call"; call: ResponseCall };

export interface ResponseState {
  readonly id?: string;
  readonly parts: readonly ResponsePart[];
  readonly isTextOpen: boolean;
  readonly sources: readonly SourceLink[];
  readonly promotions: readonly Promotion[];
  readonly verifiedAnswer?: VerifiedAnswer;
  readonly followUps: readonly string[];
  readonly usage?: CompletedResponse["usage"];
  readonly isCompleted: boolean;
}

export const EMPTY_RESPONSE: ResponseState = {
  parts: [],
  isTextOpen: false,
  sources: [],
  promotions: [],
  followUps: [],
  isCompleted: false,
};

const UNKNOWN_SKILL_NAME = "unknown";

function parseSkillName(argumentsText: string): string {
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    return typeof parsed === "object" &&
      parsed !== null &&
      "skillName" in parsed &&
      typeof parsed.skillName === "string"
      ? parsed.skillName
      : UNKNOWN_SKILL_NAME;
  } catch {
    return UNKNOWN_SKILL_NAME;
  }
}

function mapParts(
  state: ResponseState,
  update: (part: ResponsePart) => ResponsePart
): ResponseState {
  return { ...state, parts: state.parts.map(update) };
}

function completeSkills(
  state: ResponseState,
  { name, url }: { name?: string; url?: string } = {}
): ResponseState {
  return mapParts(state, (part) =>
    part.type === "skill" &&
    part.status === "running" &&
    (name === undefined || part.name === name)
      ? { ...part, status: "complete", url: url ?? part.url }
      : part
  );
}

function appendText(state: ResponseState, delta: string): ResponseState {
  const last = state.parts.at(-1);
  if (state.isTextOpen && last?.type === "text") {
    return {
      ...state,
      parts: [
        ...state.parts.slice(0, -1),
        { ...last, text: last.text + delta },
      ],
    };
  }
  return {
    ...state,
    isTextOpen: true,
    parts: [...state.parts, { type: "text", text: delta }],
  };
}

/**
  The server's done text repeats every earlier segment, so it is used
  only when nothing streamed as deltas.
 */
function finishText(state: ResponseState, text: string): ResponseState {
  const hasText = state.parts.some(({ type }) => type === "text");
  const withText = hasText || !text ? state : appendText(state, text);
  return { ...withText, isTextOpen: false };
}

function addCall(state: ResponseState, call: ResponseCall): ResponseState {
  const exists = state.parts.some(
    (part) => part.type === "call" && part.call.callId === call.callId
  );
  return exists
    ? state
    : {
        ...state,
        isTextOpen: false,
        parts: [...state.parts, { type: "call", call }],
      };
}

function updateCall(state: ResponseState, call: ResponseCall): ResponseState {
  return mapParts(state, (part) =>
    part.type === "call" && part.call.callId === call.callId
      ? { type: "call", call }
      : part
  );
}

function onItemAdded(state: ResponseState, item: OutputItem): ResponseState {
  if (item.type === "message") return { ...state, isTextOpen: false };
  if (item.type === "function_call" && item.name === SKILL_TOOL_NAME) {
    return {
      ...state,
      isTextOpen: false,
      parts: [
        ...state.parts,
        {
          type: "skill",
          name: parseSkillName(item.arguments),
          status: "running",
        },
      ],
    };
  }
  return item.type === "function_call"
    ? addCall(state, { callId: item.call_id, name: item.name })
    : state;
}

function onItemDone(state: ResponseState, item: OutputItem): ResponseState {
  if (item.type === "message") {
    return item.content
      .flatMap((content) => content.annotations ?? [])
      .reduce(applyAnnotation, { ...state, isTextOpen: false });
  }
  if (item.type === "function_call" && item.name !== SKILL_TOOL_NAME) {
    return updateCall(state, {
      callId: item.call_id,
      name: item.name,
      arguments: item.arguments,
    });
  }
  return state;
}

function addUnique<T>(
  items: readonly T[],
  item: T,
  key: (value: T) => string
): readonly T[] {
  return items.some((existing) => key(existing) === key(item))
    ? items
    : [...items, item];
}

function applyAnnotation(
  state: ResponseState,
  raw: OutputTextAnnotation
): ResponseState {
  const annotation = classifyAnnotation(raw);
  switch (annotation.kind) {
    case "reference":
      return {
        ...state,
        sources: addUnique(
          state.sources,
          { url: annotation.url, title: annotation.title },
          ({ url }) => url
        ),
      };
    case "skill":
      return completeSkills(state, annotation);
    case "verified_answer":
      return {
        ...state,
        verifiedAnswer: {
          id: annotation.id,
          updatedAt: annotation.updatedAt?.toISOString(),
        },
      };
    case "promotion": {
      const { kind: _kind, ...promotion } = annotation;
      return {
        ...state,
        promotions: addUnique(
          state.promotions,
          { id: `${promotion.type}:${promotion.title}`, ...promotion },
          ({ id }) => id
        ),
      };
    }
    case "suggested_prompt":
      return {
        ...state,
        followUps: addUnique(state.followUps, annotation.text, (text) => text),
      };
    default:
      return state;
  }
}

/** Applies one stream event. */
export function applyResponseEvent({
  state,
  event,
}: {
  state: ResponseState;
  event: ResponseStreamEvent;
}): ResponseState {
  switch (event.type) {
    case "response.created":
    case "response.in_progress":
      return { ...state, id: event.response.id };
    case "response.output_item.added":
      return onItemAdded(state, event.item);
    case "response.output_item.done":
      return onItemDone(state, event.item);
    case "response.output_text.delta":
      return appendText(state, event.delta);
    case "response.output_text.done":
      return finishText(state, event.text);
    case "response.output_text.annotation.added":
      return applyAnnotation(state, event.annotation);
    case "response.completed": {
      const { usage } = event.response;
      return {
        ...completeSkills(state),
        id: event.response.id,
        isTextOpen: false,
        isCompleted: true,
        usage: usage
          ? {
              inputTokens: usage.input_tokens,
              outputTokens: usage.output_tokens,
            }
          : undefined,
      };
    }
    default:
      return state;
  }
}

export function getResponseText(state: ResponseState): string {
  return state.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n\n");
}

export function getFunctionCalls(state: ResponseState): FunctionCall[] {
  return state.parts.flatMap((part) =>
    part.type === "call"
      ? [
          {
            callId: part.call.callId,
            name: part.call.name,
            arguments: part.call.arguments ?? "",
          },
        ]
      : []
  );
}

export function getSkillsUsed(state: ResponseState): string[] {
  const names = state.parts.flatMap((part) =>
    part.type === "skill" ? [part.name] : []
  );
  return [...new Set(names)];
}

/**
  Output items a stateless conversation replays as history. Client calls
  are kept so the outputs sent next follow their calls.
 */
export function getReplayableItems(state: ResponseState): InputItem[] {
  return state.parts.flatMap((part): InputItem[] => {
    if (part.type === "text")
      return [{ role: "assistant", content: part.text }];
    if (part.type !== "call") return [];
    const { callId, name, arguments: args = "" } = part.call;
    return [{ type: "function_call", call_id: callId, name, arguments: args }];
  });
}

const EMPTY_USAGE = { inputTokens: 0, outputTokens: 0 };

export function toCompletedResponse(
  state: ResponseState & { id: string }
): CompletedResponse {
  return {
    id: state.id,
    text: getResponseText(state),
    functionCalls: getFunctionCalls(state),
    sources: state.sources,
    promotions: state.promotions,
    skillsUsed: getSkillsUsed(state),
    verifiedAnswer: state.verifiedAnswer,
    usage: state.usage ?? EMPTY_USAGE,
  };
}
