import { describe, expect, it } from "vitest";
import { formatUserMessageContent } from "./invocationTags.js";

describe("formatUserMessageContent", () => {
  it("puts each forced skill in a tag before the text", () => {
    expect(
      formatUserMessageContent({
        text: "Write a query",
        skills: ["mongodb-query", "mongodb-schema"],
      })
    ).toBe(
      "<skill>mongodb-query</skill> <skill>mongodb-schema</skill> Write a query"
    );
  });

  it("sends the text alone without skills, and the tags alone without text", () => {
    expect(formatUserMessageContent({ text: "Hi" })).toBe("Hi");
    expect(
      formatUserMessageContent({ text: "", skills: ["mongodb-query"] })
    ).toBe("<skill>mongodb-query</skill>");
  });
});
