export const DEFAULT_API_PREFIX = "/api/v1";
export const RESPONSES_PATH = "/responses";
export const SKILLS_PATH = "/content/skills";

export const REQUEST_ORIGIN_HEADER = "X-Request-Origin";
export const TRAFFIC_TYPE_HEADER = "X-Request-Traffic-Type";
export const ENTRYPOINT_HEADER = "X-Assistant-Entrypoint";
export const CLIENT_REQUEST_ID_HEADER = "X-Client-Request-Id";
export const CLIENT_THREAD_ID_HEADER = "X-Client-Thread-Id";
/** The SDK and version, e.g. `@mongodb-js/assistant-sdk@1.2.0`, to see which versions are still in use. */
export const ASSISTANT_CLIENT_HEADER = "X-Assistant-Client";
export const SEGMENT_USER_ID_HEADER = "X-Segment-User-Id";
export const SEGMENT_ANONYMOUS_ID_HEADER = "X-Segment-Anonymous-Id";

export function makeMessageFeedbackPath({
  messageId,
}: {
  messageId: string;
}): string {
  return `/conversations/messages/${encodeURIComponent(messageId)}/feedback`;
}
