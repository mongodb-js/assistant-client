import { describe, expect, it } from "vitest";
import { serializeToolOutput, toWireDataPolicy } from "./tools.js";

describe("serializeToolOutput", () => {
  it.each([
    ["a string", "Done", "Done"],
    ["an object", { count: 1 }, '{"count":1}'],
    ["undefined", undefined, "null"],
    ["a function", () => undefined, "null"],
  ])("serializes %s", (_, output, expected) => {
    expect(serializeToolOutput(output)).toBe(expected);
  });
});

describe("toWireDataPolicy", () => {
  it("sends no policy when every field is unset", () => {
    expect(toWireDataPolicy({})).toBeUndefined();
  });

  it("sends only the fields that are set", () => {
    expect(toWireDataPolicy({ traceOutput: "omit" })).toEqual({
      trace_output: "omit",
    });
  });
});
