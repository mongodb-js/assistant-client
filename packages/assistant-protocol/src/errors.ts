import { z } from "zod";

const OpenAiErrorBodySchema = z
  .object({
    error: z
      .object({
        code: z.string().nullish(),
        message: z.string(),
      })
      .loose(),
  })
  .loose();

/** `error.code` in the server's error bodies and `error` stream events. A timeout is a server error. */
export const SERVER_ERROR_CODE = {
  INVALID_REQUEST: "invalid_request_error",
  NOT_FOUND: "not_found_error",
  RATE_LIMIT: "rate_limit_error",
  SERVER: "server_error",
} as const;

/** The server reports a full conversation only through this message. */
const CONVERSATION_LIMIT_MESSAGE_RE = /^Too many messages/;

const LegacyErrorBodySchema = z.object({ error: z.string() });
const MessageErrorBodySchema = z.object({ message: z.string() });

export interface ErrorBodyDetails {
  code?: string;
  message?: string;
}

/**
  Reads the error bodies the server returns before a stream opens: the
  OpenAI shape from the Responses route and `{ error: string }` from
  middleware.
 */
export function parseErrorBody(body: unknown): ErrorBodyDetails {
  const openAi = OpenAiErrorBodySchema.safeParse(body);
  if (openAi.success) {
    return {
      code: openAi.data.error.code ?? undefined,
      message: openAi.data.error.message,
    };
  }
  const legacy = LegacyErrorBodySchema.safeParse(body);
  if (legacy.success) return { message: legacy.data.error };
  const message = MessageErrorBodySchema.safeParse(body);
  return message.success ? { message: message.data.message } : {};
}

export function isConversationLimitMessage(message: string): boolean {
  return CONVERSATION_LIMIT_MESSAGE_RE.test(message);
}
