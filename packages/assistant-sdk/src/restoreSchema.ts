import { InputItemSchema } from "@mongodb-js/assistant-protocol";
import { z } from "zod";

const LedgerStateSchema = z.object({
  history: z.array(InputItemSchema),
  owed: z.array(
    z.tuple([
      z.string(),
      z.object({
        fallback: InputItemSchema,
        output: InputItemSchema.optional(),
      }),
    ])
  ),
});

const PartSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("text"), text: z.string() }),
  z.looseObject({
    type: z.literal("tool-call"),
    toolCall: z.looseObject({
      id: z.string(),
      name: z.string(),
      source: z.string(),
      status: z.string(),
    }),
  }),
  z.looseObject({
    type: z.literal("skill"),
    name: z.string(),
    url: z.string().optional(),
    status: z.enum(["running", "complete"]),
  }),
]);

const MessageSchema = z.looseObject({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  createdAt: z.string(),
  status: z.enum(["streaming", "complete", "stopped", "failed"]),
  parts: z.array(PartSchema),
  sources: z.array(z.looseObject({ url: z.string(), title: z.string() })),
  promotions: z.array(z.looseObject({ id: z.string(), type: z.string() })),
  followUps: z.array(z.string()),
  feedback: z
    .looseObject({ rating: z.boolean(), hasComment: z.boolean() })
    .optional(),
});

export const ResumeStateSchema = z.object({
  store: z.boolean(),
  previousResponseId: z.string().optional(),
  lastSentContext: z.string().optional(),
  storedUserMessages: z.number(),
  ledger: LedgerStateSchema,
  lastTurn: z
    .object({
      userMessageId: z.string(),
      input: z.looseObject({ text: z.string() }),
      checkpoint: z.object({
        ledger: LedgerStateSchema,
        lastSentContext: z.string().optional(),
      }),
    })
    .optional(),
});

/** The shape `initialState` must have, checked before a conversation is restored. */
export const SerializedConversationSchema = z.object({
  version: z.number(),
  threadId: z.string(),
  messages: z.array(MessageSchema),
  resume: ResumeStateSchema.optional(),
});
