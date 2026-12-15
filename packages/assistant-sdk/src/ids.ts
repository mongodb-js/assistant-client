const THREAD_ID_PREFIX = "thread";
const MESSAGE_ID_PREFIX = "msg";
const REQUEST_ID_PREFIX = "req";
const BASE_36 = 36;
/** Drops the "0." in front of `Math.random().toString(36)`. */
const RANDOM_DIGITS_START = 2;

function makeId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(BASE_36)}${Math.random()
          .toString(BASE_36)
          .slice(RANDOM_DIGITS_START)}`;
  return `${prefix}_${random}`;
}

export const makeThreadId = () => makeId(THREAD_ID_PREFIX);
export const makeMessageId = () => makeId(MESSAGE_ID_PREFIX);
export const makeRequestId = () => makeId(REQUEST_ID_PREFIX);
