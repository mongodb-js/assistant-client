import { describe, expect, it } from "vitest";
import {
  FeedbackRequestBodySchema,
  MAX_FEEDBACK_COMMENT_LENGTH,
  MAX_FEEDBACK_LABEL_LENGTH,
  MAX_FEEDBACK_LABELS,
} from "./feedback.js";

describe("FeedbackRequestBodySchema", () => {
  it("accepts a rating with a comment and labels", () => {
    expect(
      FeedbackRequestBodySchema.safeParse({
        rating: false,
        comment: "Missing an example",
        labels: ["inaccurate", "incomplete"],
      }).success
    ).toBe(true);
  });

  it("rejects labels with whitespace or duplicates", () => {
    expect(
      FeedbackRequestBodySchema.safeParse({ rating: true, labels: ["a b"] })
        .success
    ).toBe(false);
    expect(
      FeedbackRequestBodySchema.safeParse({ rating: true, labels: ["a", "a"] })
        .success
    ).toBe(false);
  });

  it("accepts a comment and a label at their max length", () => {
    expect(
      FeedbackRequestBodySchema.safeParse({
        rating: false,
        comment: "x".repeat(MAX_FEEDBACK_COMMENT_LENGTH),
        labels: ["x".repeat(MAX_FEEDBACK_LABEL_LENGTH)],
      }).success
    ).toBe(true);
  });

  it("rejects a comment or a label over their max length", () => {
    expect(
      FeedbackRequestBodySchema.safeParse({
        rating: false,
        comment: "x".repeat(MAX_FEEDBACK_COMMENT_LENGTH + 1),
      }).success
    ).toBe(false);
    expect(
      FeedbackRequestBodySchema.safeParse({
        rating: true,
        labels: ["x".repeat(MAX_FEEDBACK_LABEL_LENGTH + 1)],
      }).success
    ).toBe(false);
  });

  it("accepts exactly the max number of labels, and rejects one more", () => {
    const labels = Array.from(
      { length: MAX_FEEDBACK_LABELS },
      (_, index) => `label-${index}`
    );
    expect(
      FeedbackRequestBodySchema.safeParse({ rating: true, labels }).success
    ).toBe(true);
    expect(
      FeedbackRequestBodySchema.safeParse({
        rating: true,
        labels: [...labels, "one-too-many"],
      }).success
    ).toBe(false);
  });
});
