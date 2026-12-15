import { z } from "zod";

/**
  Server-owned tool that asks the user structured questions. It streams as a
  `function_call`, and the client answers with one `function_call_output`.
 */
export const ASK_USER_TOOL_NAME = "ask_user";

export const MAX_ASK_USER_QUESTIONS = 5;
export const MIN_ASK_USER_CHOICE_OPTIONS = 2;
export const MAX_ASK_USER_CHOICE_OPTIONS = 5;

export const ASK_USER_QUESTION_TYPES = [
  "single_select",
  "multi_select",
  "confirmation",
] as const;

export type AskUserQuestionType = (typeof ASK_USER_QUESTION_TYPES)[number];

/** The answer labels for a `confirmation` question. */
export const ASK_USER_CONFIRM = "Confirm";
export const ASK_USER_CANCEL = "Cancel";

const CONFIRMATION_ANSWERS: readonly string[] = [
  ASK_USER_CONFIRM,
  ASK_USER_CANCEL,
];

const AskUserOptionSchema = z.object({
  label: z.string().min(1),
  /** Absent when the request turns off `option_descriptions`. */
  description: z.string().optional(),
  recommended: z.boolean(),
});

export type AskUserOption = z.infer<typeof AskUserOptionSchema>;

const AskUserQuestionSchema = z
  .object({
    question: z.string().min(1),
    type: z.enum(ASK_USER_QUESTION_TYPES),
    options: z.array(AskUserOptionSchema).max(MAX_ASK_USER_CHOICE_OPTIONS),
  })
  .refine(
    ({ type, options }) =>
      type === "confirmation"
        ? options.length === 0
        : options.length >= MIN_ASK_USER_CHOICE_OPTIONS,
    {
      message: `Choice questions need ${MIN_ASK_USER_CHOICE_OPTIONS}-${MAX_ASK_USER_CHOICE_OPTIONS} options, and confirmation questions none`,
    }
  );

export type AskUserQuestion = z.infer<typeof AskUserQuestionSchema>;

/** The `arguments` of an `ask_user` function call. */
export const AskUserInputSchema = z.object({
  questions: z.array(AskUserQuestionSchema).min(1).max(MAX_ASK_USER_QUESTIONS),
});

export type AskUserInput = z.infer<typeof AskUserInputSchema>;

const AskUserChoiceAnswerSchema = z.strictObject({
  question: z.string(),
  /** Labels of the chosen options. `Confirm` or `Cancel` for confirmations. */
  selected: z.array(z.string()),
  /** The user's "Something else" text. */
  other: z.string().min(1).optional(),
});

/** A question the user skipped. The rest of the batch can still be answered. */
const AskUserSkippedAnswerSchema = z.strictObject({
  question: z.string(),
  skipped: z.literal(true),
});

const AskUserAnswerSchema = z.union([
  AskUserChoiceAnswerSchema,
  AskUserSkippedAnswerSchema,
]);

export type AskUserAnswer = z.infer<typeof AskUserAnswerSchema>;

/** The `output` of an `ask_user` function call, as JSON. */
export const AskUserOutputSchema = z.union([
  z.strictObject({ answers: z.array(AskUserAnswerSchema).min(1) }),
  z.strictObject({ dismissed: z.literal(true) }),
]);

export type AskUserOutput = z.infer<typeof AskUserOutputSchema>;

export const ASK_USER_DISMISSED_OUTPUT: AskUserOutput = { dismissed: true };

/**
  Checks that answers fit the questions they answer: one answer per question,
  in order, with known option labels, one selection for single-select and
  confirmation questions, and "Something else" text only on choice questions,
  and only when `somethingElse` is on (the default). Any question can be
  skipped.
  Returns the first problem, or `undefined` when the answers fit.
 */
export function findAskUserAnswersProblem({
  questions,
  answers,
  somethingElse = true,
}: {
  questions: readonly AskUserQuestion[];
  answers: readonly AskUserAnswer[];
  somethingElse?: boolean;
}): string | undefined {
  if (answers.length !== questions.length) {
    return `Expected ${questions.length} answer(s), got ${answers.length}`;
  }
  for (const [index, question] of questions.entries()) {
    const answer = answers[index];
    if ("skipped" in answer) continue;
    const { selected, other } = answer;
    const labels =
      question.type === "confirmation"
        ? CONFIRMATION_ANSWERS
        : question.options.map(({ label }) => label);
    const unknown = selected.find((label) => !labels.includes(label));
    if (unknown !== undefined) {
      return `Answer ${index + 1} selects an unknown option: ${unknown}`;
    }
    if (question.type === "confirmation") {
      if (selected.length !== 1 || other !== undefined) {
        return `Answer ${
          index + 1
        } must select exactly ${ASK_USER_CONFIRM} or ${ASK_USER_CANCEL}`;
      }
      continue;
    }
    if (!somethingElse && other !== undefined) {
      return `Answer ${
        index + 1
      } has "Something else" text, but "Something else" is off`;
    }
    const choices = selected.length + (other === undefined ? 0 : 1);
    if (choices === 0) {
      return `Answer ${index + 1} selects nothing`;
    }
    if (question.type === "single_select" && choices > 1) {
      return `Answer ${index + 1} selects more than one option`;
    }
  }
  return undefined;
}
