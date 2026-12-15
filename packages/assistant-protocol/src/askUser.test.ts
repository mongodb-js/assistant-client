import { describe, expect, it } from "vitest";
import {
  ASK_USER_CANCEL,
  ASK_USER_CONFIRM,
  ASK_USER_DISMISSED_OUTPUT,
  ASK_USER_TOOL_NAME,
  AskUserInputSchema,
  AskUserOutputSchema,
  MAX_ASK_USER_CHOICE_OPTIONS,
  MAX_ASK_USER_QUESTIONS,
  findAskUserAnswersProblem,
  type AskUserQuestion,
} from "./askUser.js";
import { RESERVED_TOOL_NAMES } from "./request.js";

const option = (label: string, recommended = false) => ({
  label,
  description: `Pick ${label}`,
  recommended,
});

const singleSelect: AskUserQuestion = {
  question: "Which language?",
  type: "single_select",
  options: [option("Python", true), option("Node.js")],
};

const multiSelect: AskUserQuestion = {
  question: "Which features?",
  type: "multi_select",
  options: [option("Transactions"), option("Change streams")],
};

const confirmation: AskUserQuestion = {
  question: "Drop the index?",
  type: "confirmation",
  options: [],
};

describe("AskUserInputSchema", () => {
  it("accepts a batch of all three question types", () => {
    expect(
      AskUserInputSchema.safeParse({
        questions: [singleSelect, multiSelect, confirmation],
      }).success
    ).toBe(true);
  });

  it(`accepts ${MAX_ASK_USER_QUESTIONS} questions`, () => {
    expect(
      AskUserInputSchema.safeParse({
        questions: Array.from(
          { length: MAX_ASK_USER_QUESTIONS },
          () => confirmation
        ),
      }).success
    ).toBe(true);
  });

  it("accepts options without descriptions", () => {
    expect(
      AskUserInputSchema.safeParse({
        questions: [
          {
            ...singleSelect,
            options: [
              { label: "Python", recommended: true },
              { label: "Node.js", recommended: false },
            ],
          },
        ],
      }).success
    ).toBe(true);
  });

  it.each([
    ["an empty batch", { questions: [] }],
    [
      "too many questions",
      {
        questions: Array.from(
          { length: MAX_ASK_USER_QUESTIONS + 1 },
          () => confirmation
        ),
      },
    ],
    [
      "a choice question with one option",
      { questions: [{ ...singleSelect, options: [option("Python")] }] },
    ],
    [
      "a choice question with too many options",
      {
        questions: [
          {
            ...singleSelect,
            options: Array.from(
              { length: MAX_ASK_USER_CHOICE_OPTIONS + 1 },
              (_, index) => option(`Option ${index}`)
            ),
          },
        ],
      },
    ],
    [
      "a confirmation question with options",
      { questions: [{ ...confirmation, options: [option("Yes")] }] },
    ],
  ])("rejects %s", (_, input) => {
    expect(AskUserInputSchema.safeParse(input).success).toBe(false);
  });
});

describe("AskUserOutputSchema", () => {
  it.each([
    { answers: [{ question: "Which language?", selected: ["Python"] }] },
    { answers: [{ question: "Which language?", selected: [], other: "Go" }] },
    { answers: [{ question: "Which language?", skipped: true }] },
    { dismissed: true },
    ASK_USER_DISMISSED_OUTPUT,
  ])("accepts %o", (output) => {
    expect(AskUserOutputSchema.safeParse(output).success).toBe(true);
  });

  it.each([
    { answers: [] },
    { answers: [{ question: "Which language?", selected: [], skipped: true }] },
    { answers: [{ question: "Which language?", skipped: false }] },
    { answers: [{ question: "Which language?", selected: [], other: "" }] },
    { dismissed: false },
    { answers: [], dismissed: true },
  ])("rejects %o", (output) => {
    expect(AskUserOutputSchema.safeParse(output).success).toBe(false);
  });
});

describe("findAskUserAnswersProblem", () => {
  const questions = [singleSelect, multiSelect, confirmation];

  it("accepts answers that fit the questions", () => {
    expect(
      findAskUserAnswersProblem({
        questions,
        answers: [
          { question: singleSelect.question, selected: [], other: "Go" },
          {
            question: multiSelect.question,
            selected: ["Transactions", "Change streams"],
            other: "Search",
          },
          { question: confirmation.question, selected: [ASK_USER_CANCEL] },
        ],
      })
    ).toBeUndefined();
  });

  it.each([
    [
      "a missing answer",
      [{ question: "Which language?", selected: ["Python"] }],
    ],
    [
      "an unknown option",
      [
        { question: "Which language?", selected: ["Rust"] },
        { question: "Which features?", selected: ["Transactions"] },
        { question: "Drop the index?", selected: [ASK_USER_CONFIRM] },
      ],
    ],
    [
      "two choices on a single-select question",
      [
        { question: "Which language?", selected: ["Python"], other: "Go" },
        { question: "Which features?", selected: ["Transactions"] },
        { question: "Drop the index?", selected: [ASK_USER_CONFIRM] },
      ],
    ],
    [
      "no choice on a multi-select question",
      [
        { question: "Which language?", selected: ["Python"] },
        { question: "Which features?", selected: [] },
        { question: "Drop the index?", selected: [ASK_USER_CONFIRM] },
      ],
    ],
    [
      "no choice on a single-select question",
      [
        { question: "Which language?", selected: [] },
        { question: "Which features?", selected: ["Transactions"] },
        { question: "Drop the index?", selected: [ASK_USER_CONFIRM] },
      ],
    ],
    [
      "two selections on a confirmation question",
      [
        { question: "Which language?", selected: ["Python"] },
        { question: "Which features?", selected: ["Transactions"] },
        {
          question: "Drop the index?",
          selected: [ASK_USER_CONFIRM, ASK_USER_CANCEL],
        },
      ],
    ],
    [
      "free text on a confirmation question",
      [
        { question: "Which language?", selected: ["Python"] },
        { question: "Which features?", selected: ["Transactions"] },
        { question: "Drop the index?", selected: [], other: "Maybe" },
      ],
    ],
  ])("reports %s", (_, answers) => {
    expect(findAskUserAnswersProblem({ questions, answers })).toBeTypeOf(
      "string"
    );
  });

  it("accepts skipped questions alongside answered ones", () => {
    expect(
      findAskUserAnswersProblem({
        questions,
        answers: [
          { question: singleSelect.question, skipped: true },
          { question: multiSelect.question, selected: ["Transactions"] },
          { question: confirmation.question, skipped: true },
        ],
      })
    ).toBeUndefined();
  });

  describe('with "Something else" off', () => {
    it("reports free text on a choice question", () => {
      expect(
        findAskUserAnswersProblem({
          questions: [singleSelect],
          answers: [
            { question: singleSelect.question, selected: [], other: "Go" },
          ],
          somethingElse: false,
        })
      ).toBeTypeOf("string");
    });

    it("accepts answers that only select options", () => {
      expect(
        findAskUserAnswersProblem({
          questions: [singleSelect],
          answers: [{ question: singleSelect.question, selected: ["Python"] }],
          somethingElse: false,
        })
      ).toBeUndefined();
    });
  });
});

describe("ask_user in the request schema", () => {
  it("reserves the ask_user tool name for client tool definitions", () => {
    expect(RESERVED_TOOL_NAMES).toContain(ASK_USER_TOOL_NAME);
  });
});
