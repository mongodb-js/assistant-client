import type { AssistantErrorCode } from "@mongodb-js/assistant-sdk";

export const DEFAULT_ERROR_MESSAGE = "Something went wrong.";
/** The composer explains a full conversation, so its answer shows no error. */
export const CONVERSATION_LIMIT: AssistantErrorCode = "conversation-limit";
export const ERROR_MESSAGES: Readonly<Record<AssistantErrorCode, string>> = {
  network: "Couldn't reach the assistant. Check your connection.",
  unauthorized: "Your session expired. Sign in again.",
  forbidden: "You don't have access to the assistant here.",
  "rate-limited": "Too many requests. Try again in a moment.",
  "conversation-not-found":
    "This conversation is no longer available. Start a new chat.",
  "conversation-limit": "This conversation is full. Start a new chat.",
  "request-too-large": "Your message is too long. Shorten it and try again.",
  "bad-request": "The assistant couldn't process this request.",
  server: DEFAULT_ERROR_MESSAGE,
  "stream-interrupted": "The answer was cut off. Try again.",
  "tool-step-limit": "This took too many steps to answer.",
  "tool-limit": "This took too many steps to answer.",
  "input-item-limit": "This conversation is full. Start a new chat.",
  aborted: "The response was stopped.",
};
