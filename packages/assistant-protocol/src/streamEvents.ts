import { z } from "zod";

const UrlCitationAnnotationSchema = z
  .object({
    type: z.literal("url_citation"),
    url: z.string(),
    title: z.string(),
    start_index: z.number().optional(),
    end_index: z.number().optional(),
  })
  .loose();

const FileCitationAnnotationSchema = z
  .object({
    type: z.literal("file_citation"),
    file_id: z.string(),
    filename: z.string(),
    index: z.number().optional(),
  })
  .loose();

const OutputTextAnnotationSchema = z.union([
  UrlCitationAnnotationSchema,
  FileCitationAnnotationSchema,
  z.object({ type: z.string() }).loose(),
]);

export type FileCitationAnnotation = z.infer<
  typeof FileCitationAnnotationSchema
>;
export type OutputTextAnnotation = z.infer<typeof OutputTextAnnotationSchema>;

const OutputMessageItemSchema = z
  .object({
    type: z.literal("message"),
    id: z.string(),
    role: z.literal("assistant"),
    content: z.array(
      z
        .object({
          type: z.string(),
          text: z.string().optional(),
          annotations: z.array(OutputTextAnnotationSchema).optional(),
        })
        .loose()
    ),
  })
  .loose();

const FunctionCallItemSchema = z
  .object({
    type: z.literal("function_call"),
    id: z.string().optional(),
    call_id: z.string(),
    name: z.string(),
    arguments: z.string(),
  })
  .loose();

const UnknownOutputItemSchema = z
  .unknown()
  .transform((raw) => ({ type: "unknown" as const, raw }));

const OutputItemSchema = z.union([
  OutputMessageItemSchema,
  FunctionCallItemSchema,
  UnknownOutputItemSchema,
]);

export type OutputItem = z.infer<typeof OutputItemSchema>;

const ResponseObjectSchema = z
  .object({
    id: z.string(),
    conversation: z.object({ id: z.string() }).nullish(),
    usage: z
      .object({ input_tokens: z.number(), output_tokens: z.number() })
      .loose()
      .nullish(),
  })
  .loose();

const ErrorDetailSchema = z
  .object({
    code: z.string().nullish(),
    message: z.string(),
  })
  .loose();

const ResponseLifecycleEventSchema = z.object({
  type: z.enum([
    "response.created",
    "response.in_progress",
    "response.completed",
  ]),
  response: ResponseObjectSchema,
});

const StreamIndexSchema = z.number().int().optional();

const OutputItemEventSchema = z.object({
  type: z.enum(["response.output_item.added", "response.output_item.done"]),
  output_index: StreamIndexSchema,
  item: OutputItemSchema,
});

const TextPartFieldsSchema = z.object({
  item_id: z.string().optional(),
  output_index: StreamIndexSchema,
  content_index: StreamIndexSchema,
});

const OutputTextDeltaEventSchema = TextPartFieldsSchema.extend({
  type: z.literal("response.output_text.delta"),
  delta: z.string(),
});

const OutputTextDoneEventSchema = TextPartFieldsSchema.extend({
  type: z.literal("response.output_text.done"),
  text: z.string(),
});

const AnnotationAddedEventSchema = TextPartFieldsSchema.extend({
  type: z.literal("response.output_text.annotation.added"),
  annotation_index: StreamIndexSchema,
  annotation: OutputTextAnnotationSchema,
});

const UNKNOWN_STREAM_ERROR_MESSAGE = "Unknown stream error";

/** The server nests error details; OpenAI puts them at the top level. */
const ErrorEventSchema = z
  .object({
    type: z.literal("error"),
    error: ErrorDetailSchema.optional(),
    code: z.string().nullish(),
    message: z.string().optional(),
  })
  .transform(({ error, code, message }) => ({
    type: "error" as const,
    error: error ?? { code, message: message ?? UNKNOWN_STREAM_ERROR_MESSAGE },
  }));

const ResponseStreamEventSchema = z.union([
  ResponseLifecycleEventSchema,
  OutputItemEventSchema,
  OutputTextDeltaEventSchema,
  OutputTextDoneEventSchema,
  AnnotationAddedEventSchema,
  ErrorEventSchema,
]);

export type ResponseStreamEvent =
  | z.infer<typeof ResponseStreamEventSchema>
  | { type: "unknown"; raw: unknown };

/** Parses one SSE payload. Unknown or malformed events are kept as `unknown`. */
export function parseResponseStreamEvent(raw: unknown): ResponseStreamEvent {
  const parsed = ResponseStreamEventSchema.safeParse(raw);
  return parsed.success ? parsed.data : { type: "unknown", raw };
}
