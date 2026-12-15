import {
  createInputLedger,
  type InputLedger,
  type LedgerState,
} from "./inputLedger.js";

/** What the server has seen of a conversation, so the next request continues it. */
export interface History {
  readonly store: boolean;
  readonly ledger: InputLedger;
  /** Stored conversations continue from this response. */
  previousResponseId?: string;
  /** Context is resent only when it changes. */
  lastSentContext?: string;
}

export interface HistoryCheckpoint {
  readonly ledger: LedgerState;
  readonly lastSentContext?: string;
}

export function createHistory({
  store,
  ledger,
  previousResponseId,
  lastSentContext,
}: {
  store: boolean;
  ledger?: LedgerState;
  previousResponseId?: string;
  lastSentContext?: string;
}): History {
  return {
    store,
    ledger: createInputLedger({ store, initialState: ledger }),
    previousResponseId,
    lastSentContext,
  };
}

export function isLedgerEmpty(history: History): boolean {
  return history.ledger.exportState().history.length === 0;
}

export function checkpointHistory(history: History): HistoryCheckpoint {
  return {
    ledger: history.ledger.exportState(),
    lastSentContext: history.lastSentContext,
  };
}

/**
  Rewinds a stateless history. A stored conversation cannot rewind:
  the server always appends to the end, so it keeps its previous
  response and the context the server last received.
 */
export function rewindHistory({
  history,
  checkpoint,
}: {
  history: History;
  checkpoint: HistoryCheckpoint;
}): void {
  if (history.store) return;
  history.ledger.rewind(checkpoint.ledger);
  history.lastSentContext = checkpoint.lastSentContext;
}
