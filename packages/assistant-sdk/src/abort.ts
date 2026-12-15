import { AssistantError } from "./errors.js";

export function abortedError(): AssistantError {
  return new AssistantError({ code: "aborted", message: "Request aborted" });
}

/**
  Settles like `promise`, but rejects with an `aborted` error as soon as
  `signal` aborts, and with `timeout.error()` after `timeout.ms`, so a
  stop never waits on slow host code. Removes its listener and timer
  once settled.
 */
export function raceAbort<T>({
  promise,
  signal,
  timeout,
}: {
  promise: Promise<T>;
  signal: AbortSignal;
  timeout?: { ms: number; error: () => Error };
}): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortedError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => settle(() => reject(abortedError()));
    const timer = timeout
      ? setTimeout(() => settle(() => reject(timeout.error())), timeout.ms)
      : undefined;
    function settle(finish: () => void) {
      signal.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      finish();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    );
  });
}

/**
  A controller that also aborts when `signal` does, so work can be
  cancelled on its own. Call `unlink` once the work settles.
 */
export function createLinkedController({ signal }: { signal: AbortSignal }): {
  controller: AbortController;
  unlink: () => void;
} {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  return {
    controller,
    unlink: () => signal.removeEventListener("abort", abort),
  };
}

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
export function waitUnlessAborted({
  ms,
  signal,
}: {
  ms: number;
  signal: AbortSignal;
}): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
