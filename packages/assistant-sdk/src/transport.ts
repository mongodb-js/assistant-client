import {
  ASSISTANT_CLIENT_HEADER,
  CLIENT_REQUEST_ID_HEADER,
  CLIENT_THREAD_ID_HEADER,
  ENTRYPOINT_HEADER,
  ORIGIN_ONLY_SURFACES,
  REQUEST_ORIGIN_HEADER,
  SEGMENT_ANONYMOUS_ID_HEADER,
  SEGMENT_USER_ID_HEADER,
  SURFACE_ORIGINS,
  TRAFFIC_TYPE_HEADER,
  parseErrorBody,
  type Surface,
} from "@mongodb-js/assistant-protocol";
import type { AnalyticsContext } from "./client.js";
import {
  AssistantError,
  errorCodeForResponse,
  toAssistantError,
} from "./errors.js";
import { safeJsonParse } from "./json.js";
import type { AssistantLogger } from "./logger.js";
import { SDK_PACKAGE_NAME, SDK_VERSION } from "./version.js";

const KNOWLEDGE_SERVICE_BASE_URL = "https://knowledge.mongodb.com/api/v1";
const ASSISTANT_CLIENT = `${SDK_PACKAGE_NAME}@${SDK_VERSION}`;
const CONTENT_TYPE_HEADER = "Content-Type";
const JSON_CONTENT_TYPE = "application/json";

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/**
  Other surfaces send the current page, read per request so single-page
  apps report where the user is. The server only matches on the host and
  path, so credentials, the query and the fragment are never sent.
  Outside a browser the bare surface is sent, which the server doesn't
  map to an origin, so origin-based storage and tracing defaults don't apply.
 */
function getRequestOrigin(surface: Surface): string {
  const fixedOrigin = SURFACE_ORIGINS[surface];
  if (fixedOrigin) return fixedOrigin;
  const href = globalThis.location?.href;
  if (!href) return surface;
  const page = new URL(href);
  return ORIGIN_ONLY_SURFACES.has(surface)
    ? page.origin
    : `${page.origin}${page.pathname}`;
}

export interface SendOptions {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  requestId: string;
  signal?: AbortSignal;
  threadId?: string;
  entrypoint?: string;
  /** Sends the session cookie, which owns stored conversations. */
  usesSession: boolean;
}

export interface Transport {
  /** Resolves with an OK response, or rejects with an `AssistantError`. */
  send(options: SendOptions): Promise<Response>;
  /** Like `send`, and resolves with the parsed body. Text that is not JSON is returned as is. */
  sendForJson(options: SendOptions): Promise<unknown>;
}

export function createTransport({
  baseUrl = KNOWLEDGE_SERVICE_BASE_URL,
  surface,
  trafficType,
  getHeaders,
  getAnalytics,
  fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
  logger,
}: {
  baseUrl?: string | (() => string);
  surface: Surface;
  trafficType?: string;
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  getAnalytics: () => AnalyticsContext;
  fetch?: typeof fetch;
  logger: AssistantLogger;
}): Transport {
  if (!fetchImpl) {
    throw new Error("No fetch implementation found. Pass `fetch` explicitly.");
  }
  const fetchFn = fetchImpl;
  const getRoot = () =>
    trimTrailingSlashes(typeof baseUrl === "function" ? baseUrl() : baseUrl);

  async function makeHeaders({
    requestId,
    threadId,
    entrypoint,
    body,
  }: SendOptions): Promise<Headers> {
    const headers = new Headers(await getHeaders?.());
    if (body !== undefined) headers.set(CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE);
    headers.set(ASSISTANT_CLIENT_HEADER, ASSISTANT_CLIENT);
    headers.set(REQUEST_ORIGIN_HEADER, getRequestOrigin(surface));
    headers.set(CLIENT_REQUEST_ID_HEADER, requestId);
    if (entrypoint) headers.set(ENTRYPOINT_HEADER, entrypoint);
    if (threadId) headers.set(CLIENT_THREAD_ID_HEADER, threadId);
    if (trafficType) headers.set(TRAFFIC_TYPE_HEADER, trafficType);
    const { segmentUserId, segmentAnonymousId } = getAnalytics();
    if (segmentUserId) headers.set(SEGMENT_USER_ID_HEADER, segmentUserId);
    if (segmentAnonymousId) {
      headers.set(SEGMENT_ANONYMOUS_ID_HEADER, segmentAnonymousId);
    }
    return headers;
  }

  async function request(options: SendOptions): Promise<Response> {
    const headers = await makeHeaders(options).catch((error: unknown) => {
      throw toAssistantError({
        error,
        code: "network",
        signal: options.signal,
      });
    });
    try {
      return await fetchFn(`${getRoot()}${options.path}`, {
        method: options.method,
        headers: Object.fromEntries(headers.entries()),
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        credentials: options.usesSession ? "include" : "omit",
        signal: options.signal,
      });
    } catch (error) {
      throw toAssistantError({
        error,
        code: "network",
        signal: options.signal,
      });
    }
  }

  const transport: Transport = {
    async send(options) {
      const { requestId } = options;
      try {
        const response = await request(options);
        if (!response.ok) throw await toHttpError(response);
        return response;
      } catch (error) {
        const assistantError = toAssistantError({
          error,
          requestId,
          signal: options.signal,
        });
        logger.debug("Assistant request failed", {
          requestId,
          path: options.path,
          code: assistantError.code,
          httpStatus: assistantError.httpStatus,
        });
        throw assistantError;
      }
    },
    async sendForJson(options) {
      const response = await transport.send(options);
      const text = await response.text().catch((error: unknown) => {
        throw toAssistantError({
          error,
          code: "network",
          requestId: options.requestId,
          signal: options.signal,
        });
      });
      return safeJsonParse(text);
    },
  };
  return transport;
}

async function toHttpError(response: Response): Promise<AssistantError> {
  const text = await response.text().catch(() => "");
  const { code, message = `Request failed with status ${response.status}` } =
    parseErrorBody(safeJsonParse(text));
  return new AssistantError({
    code: errorCodeForResponse({ httpStatus: response.status, code, message }),
    message,
    httpStatus: response.status,
  });
}
