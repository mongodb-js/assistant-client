export const CHAT_MODEL_LATEST = "mongodb-chat-latest";
export const AGENT_MODEL_LATEST = "mongodb-agent-latest";
export const SLIM_MODEL_LATEST = "mongodb-slim-latest";

/** Known aliases autocomplete, while pinned model IDs remain valid. */
export type AssistantModel =
  | typeof CHAT_MODEL_LATEST
  | typeof AGENT_MODEL_LATEST
  | typeof SLIM_MODEL_LATEST
  | (string & NonNullable<unknown>);
