import { z } from "zod";

export const MAX_FEEDBACK_COMMENT_LENGTH = 500;
export const MAX_FEEDBACK_LABELS = 10;
export const MAX_FEEDBACK_LABEL_LENGTH = 20;
const NON_WHITESPACE_RE = /^\S+$/;

/** One submission per message: the rating with an optional comment and labels. */
export const FeedbackRequestBodySchema = z.object({
  rating: z.boolean(),
  comment: z.string().min(1).max(MAX_FEEDBACK_COMMENT_LENGTH).optional(),
  labels: z
    .array(
      z.string().min(1).max(MAX_FEEDBACK_LABEL_LENGTH).regex(NON_WHITESPACE_RE)
    )
    .max(MAX_FEEDBACK_LABELS)
    .refine((labels) => new Set(labels).size === labels.length, {
      message: "Labels must not contain duplicates",
    })
    .optional(),
  /** Keeps the comment when the conversation is not stored. */
  alwaysStoreCommentOverride: z.boolean().optional(),
});

export type FeedbackRequestBody = z.infer<typeof FeedbackRequestBodySchema>;
