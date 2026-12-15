import {
  SERVER_ERROR_CODE,
  isConversationLimitMessage,
} from "@mongodb-js/assistant-protocol";

export type AssistantErrorCode =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "rate-limited"
  | "conversation-not-found"
  | "conversation-limit"
  | "request-too-large"
  | "bad-request"
  | "server"
  | "stream-interrupted"
  | "tool-step-limit"
  | "tool-limit"
  | "input-item-limit"
  | "aborted";

const RETRYABLE_CODES: ReadonlySet<AssistantErrorCode> = new Set([
  "network",
  "rate-limited",
  "server",
  "stream-interrupted",
]);

export class AssistantError extends Error {
  readonly code: AssistantErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  /** `X-Client-Request-Id` of the failed request. Search server logs for it. */
  readonly requestId?: string;

  constructor({
    code,
    message,
    httpStatus,
    requestId,
    cause,
  }: {
    code: AssistantErrorCode;
    message: string;
    httpStatus?: number;
    requestId?: string;
    cause?: unknown;
  }) {
    super(message, { cause });
    this.name = "AssistantError";
    this.code = code;
    this.retryable = RETRYABLE_CODES.has(code);
    this.httpStatus = httpStatus;
    this.requestId = requestId;
  }
}

const HTTP_STATUS_CODES: Readonly<Record<number, AssistantErrorCode>> = {
  401: "unauthorized",
  403: "forbidden",
  413: "request-too-large",
  429: "rate-limited",
};

const MIN_SERVER_ERROR_STATUS = 500;

/** `code` is the server's OpenAI error code, which only Responses route errors carry. */
export function errorCodeForResponse({
  httpStatus,
  code,
  message,
}: {
  httpStatus: number;
  code?: string;
  message: string;
}): AssistantErrorCode {
  if (httpStatus >= MIN_SERVER_ERROR_STATUS) return "server";
  if (isConversationLimitMessage(message)) return "conversation-limit";
  if (code === SERVER_ERROR_CODE.NOT_FOUND) return "conversation-not-found";
  return HTTP_STATUS_CODES[httpStatus] ?? "bad-request";
}

const STREAM_ERROR_CODES: ReadonlyMap<string, AssistantErrorCode> = new Map([
  [SERVER_ERROR_CODE.INVALID_REQUEST, "bad-request"],
  [SERVER_ERROR_CODE.NOT_FOUND, "conversation-not-found"],
  [SERVER_ERROR_CODE.RATE_LIMIT, "rate-limited"],
]);

/** Classifies an `error` stream event, which the server sends once the stream is open. */
export function errorCodeForStreamError({
  code,
  message,
}: {
  code?: string | null;
  message: string;
}): AssistantErrorCode {
  if (isConversationLimitMessage(message)) return "conversation-limit";
  return (code && STREAM_ERROR_CODES.get(code)) || "server";
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof AssistantError && error.code === "aborted") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "AbortError")
  );
}

/**
  Wraps any thrown value. `code` applies when it is not already known.
  An aborted `signal` makes it a stop whatever was thrown, since fetch
  rejects with the abort reason the caller chose. Without an aborted
  `signal`, an abort error came from elsewhere, such as a host fetch
  timeout, so it takes `code` instead.
 */
export function toAssistantError({
  error,
  code = "bad-request",
  requestId,
  signal,
}: {
  error: unknown;
  code?: AssistantErrorCode;
  requestId?: string;
  signal?: AbortSignal;
}): AssistantError {
  const isAborted = signal?.aborted ?? false;
  const isStrayAbort = !isAborted && isAbortError(error);
  if (
    error instanceof AssistantError &&
    !isStrayAbort &&
    (error.requestId || !requestId) &&
    (error.code === "aborted" || !isAborted)
  ) {
    return error;
  }
  if (isAborted) {
    return new AssistantError({
      code: "aborted",
      message: "Request aborted",
      requestId,
      cause: error,
    });
  }
  if (error instanceof AssistantError && !isStrayAbort) {
    return new AssistantError({
      code: error.code,
      message: error.message,
      httpStatus: error.httpStatus,
      requestId,
      cause: error.cause,
    });
  }
  return new AssistantError({
    code,
    message: error instanceof Error ? error.message : String(error),
    requestId,
    cause: error,
  });
}

const ISSUE_SEPARATOR = "; ";

/** A readable summary of what failed validation. */
export function describeZodError(error: {
  issues: readonly { message: string }[];
}): string {
  return error.issues.map(({ message }) => message).join(ISSUE_SEPARATOR);
}
