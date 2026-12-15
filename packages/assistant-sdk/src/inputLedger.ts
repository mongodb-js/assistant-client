import {
  MAX_INPUT_ITEMS,
  type InputItem,
} from "@mongodb-js/assistant-protocol";
import { AssistantError } from "./errors.js";

/** An output the server is owed. `fallback` is sent if the call never ran. */
export interface OwedOutput {
  fallback: InputItem;
  output?: InputItem;
}

interface OwedEntry extends OwedOutput {
  /** The output may be sent only during the turn that produced it. */
  isTurnScoped: boolean;
}

/** Plain data, so a conversation can be exported and restored. */
export interface LedgerState {
  history: readonly InputItem[];
  owed: readonly (readonly [callId: string, owed: OwedOutput])[];
}

interface InputRound {
  /** The request's `input`. */
  readonly input: InputItem[];
  /** The response contains a call that needs an answer. */
  sawCall(callId: string, fallback: InputItem): void;
  /** The response completed. `replayable` is replayed when stateless. */
  commit(replayable: readonly InputItem[]): void;
  /**
    The response ended early. `isSaved` says whether a stored
    conversation keeps the request and what was streamed, as it does
    when the client stops reading but the server finishes.
   */
  abandon({ isSaved }: { isSaved: boolean }): void;
  /** The ledger as it will be once the server keeps this round. */
  exportKept(): LedgerState;
}

export interface InputLedger {
  beginRound(newItems: readonly InputItem[]): InputRound;
  /**
    Records the output for a call that is still owed. Returns false once
    it was sent, or while its fallback is being sent. A turn-scoped output
    is never exported. Once the turn ends, an unsent one reverts to its
    fallback and a sent one is withheld from replayed history.
   */
  fulfil(
    callId: string,
    output: InputItem,
    options?: { isTurnScoped?: boolean }
  ): boolean;
  /** Removes this turn's turn-scoped outputs from what later turns send. */
  endTurn(): void;
  exportState(): LedgerState;
  /** Restores exported state. */
  rewind(state: LedgerState): void;
}

const WITHHELD_OUTPUT = JSON.stringify({
  error: "This result is withheld from later turns by the tool's data policy.",
});

/** Turn-scoped outputs are left out, so a restored call sends its fallback. */
function toExportedOwed(
  entries: Iterable<[string, OwedEntry]>
): [string, OwedOutput][] {
  return [...entries].map(([callId, { fallback, output, isTurnScoped }]) => [
    callId,
    output && !isTurnScoped ? { fallback, output } : { fallback },
  ]);
}

function toOwedEntries(state: LedgerState | undefined): Map<string, OwedEntry> {
  return new Map(
    (state?.owed ?? []).map(([callId, owed]) => [
      callId,
      { ...owed, isTurnScoped: false },
    ])
  );
}

function isUserMessage(item: InputItem): boolean {
  return "role" in item && item.role === "user";
}

function isDeveloperMessage(item: InputItem): boolean {
  return "role" in item && item.role === "developer";
}

/** True when every tool output in `items` follows its call. */
function isSelfContained(items: readonly InputItem[]): boolean {
  const callIds = new Set<string>();
  return items.every((item) => {
    if (item.type === "function_call") callIds.add(item.call_id);
    return item.type !== "function_call_output" || callIds.has(item.call_id);
  });
}

/**
  The newest `limit` items, starting at a user message when possible and
  never splitting a call from its output. Undefined when no such window fits.
 */
function takeNewest(
  items: readonly InputItem[],
  limit: number
): InputItem[] | undefined {
  if (items.length <= limit) return [...items];
  const starts = Array.from(
    { length: limit },
    (_, offset) => items.length - limit + offset
  );
  const isValidStart = (start: number) => isSelfContained(items.slice(start));
  const start =
    starts.find(
      (index) => isUserMessage(items[index]) && isValidStart(index)
    ) ?? starts.find(isValidStart);
  return start === undefined ? undefined : items.slice(start);
}

/**
  Keeps the newest items. The newest developer message, which holds
  the host's latest context, is kept even when older turns are dropped,
  because context is resent only when it changes.
 */
function truncateHistory(items: readonly InputItem[]): InputItem[] | undefined {
  if (items.length <= MAX_INPUT_ITEMS) return [...items];
  const contextIndex = items.findLastIndex(isDeveloperMessage);
  const newest = takeNewest(items, MAX_INPUT_ITEMS);
  if (
    !newest ||
    contextIndex === -1 ||
    contextIndex >= items.length - newest.length
  ) {
    return newest;
  }
  const rest = takeNewest(items, MAX_INPUT_ITEMS - 1);
  return rest && [items[contextIndex], ...rest];
}

function toStatelessInput(items: readonly InputItem[]): InputItem[] {
  const input = truncateHistory(items);
  if (!input) {
    throw new AssistantError({
      code: "input-item-limit",
      message: `This turn needs more than ${MAX_INPUT_ITEMS} input items, which a stateless conversation cannot send.`,
    });
  }
  return input;
}

/**
  Builds each request's `input`. Stored conversations send only new
  items; stateless ones replay history. Every call the server keeps is
  answered: its output stays owed until a request that the server keeps
  delivers it, so a stop or failure never leaves a call unanswered.
 */
export function createInputLedger({
  store,
  initialState,
}: {
  store: boolean;
  initialState?: LedgerState;
}): InputLedger {
  let history: InputItem[] = [...(initialState?.history ?? [])];
  let owed = toOwedEntries(initialState);
  /** This turn's calls whose output may not outlive the turn. */
  const turnScoped = new Set<string>();
  const withhold = (items: readonly InputItem[]): InputItem[] =>
    items.map((item) =>
      item.type === "function_call_output" && turnScoped.has(item.call_id)
        ? { ...item, output: WITHHELD_OUTPUT }
        : item
    );
  /** Calls whose fallback is in an unsettled request, so it is too late to fulfil them. */
  const pendingFallbacks = new Set<string>();

  return {
    beginRound(newItems) {
      const answeredCallIds = [...owed.keys()];
      const fallbackCallIds = answeredCallIds.filter(
        (callId) => !owed.get(callId)?.output
      );
      const sent = [
        ...[...owed.values()].map(({ output, fallback }) => output ?? fallback),
        ...newItems,
      ];
      const input = store ? sent : toStatelessInput([...history, ...sent]);
      fallbackCallIds.forEach((callId) => pendingFallbacks.add(callId));
      const callsMade: [callId: string, fallback: InputItem][] = [];
      // The server keeps a request only with its response, so the calls
      // it answered and the calls it made change together.
      const keptOwed = () => {
        const next = new Map(owed);
        answeredCallIds.forEach((callId) => next.delete(callId));
        callsMade.forEach(([callId, fallback]) => {
          if (!next.has(callId)) {
            next.set(callId, { fallback, isTurnScoped: false });
          }
        });
        return next;
      };
      const keep = (replayable: readonly InputItem[]) => {
        if (!store) {
          const next = [...history, ...sent, ...replayable];
          history = truncateHistory(next) ?? next;
        }
        owed = keptOwed();
      };
      let isSettled = false;
      /** Returns false if the round already settled. */
      const settle = () => {
        if (isSettled) return false;
        isSettled = true;
        fallbackCallIds.forEach((callId) => pendingFallbacks.delete(callId));
        return true;
      };
      return {
        input,
        sawCall(callId, fallback) {
          callsMade.push([callId, fallback]);
        },
        commit(replayable) {
          if (settle()) keep(replayable);
        },
        abandon({ isSaved }) {
          if (settle() && store && isSaved) keep([]);
        },
        exportKept: () => ({
          history: withhold(history),
          owed: toExportedOwed(keptOwed()),
        }),
      };
    },
    fulfil(callId, output, { isTurnScoped = false } = {}) {
      const entry = owed.get(callId);
      if (!entry || pendingFallbacks.has(callId)) return false;
      owed.set(callId, { ...entry, output, isTurnScoped });
      if (isTurnScoped) turnScoped.add(callId);
      return true;
    },
    endTurn() {
      history = withhold(history);
      turnScoped.clear();
      owed.forEach((entry, callId) => {
        if (entry.isTurnScoped) {
          owed.set(callId, { fallback: entry.fallback, isTurnScoped: false });
        }
      });
    },
    exportState: () => ({
      history: withhold(history),
      owed: toExportedOwed(owed),
    }),
    rewind(state) {
      history = [...state.history];
      owed = toOwedEntries(state);
    },
  };
}
