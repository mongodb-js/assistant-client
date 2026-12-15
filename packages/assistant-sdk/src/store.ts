export interface Store<State> {
  get(): State;
  set(state: State): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/**
  Immutable state whose listeners run once per microtask, so streamed
  deltas do not notify once per token. Matches `useSyncExternalStore`.
 */
export function createStore<State>({
  initial,
  onListenerError,
}: {
  initial: State;
  /** A throwing listener does not stop the others. */
  onListenerError: (error: unknown) => void;
}): Store<State> {
  let state = initial;
  const listeners = new Set<() => void>();
  let isScheduled = false;
  return {
    get: () => state,
    set(next) {
      state = next;
      if (isScheduled) return;
      isScheduled = true;
      queueMicrotask(() => {
        isScheduled = false;
        listeners.forEach((listener) => {
          try {
            listener();
          } catch (error) {
            onListenerError(error);
          }
        });
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => listeners.clear(),
  };
}
