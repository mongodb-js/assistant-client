import { describe, expect, it } from "vitest";
import { isConversationLimitMessage, parseErrorBody } from "./errors.js";

describe("parseErrorBody", () => {
  it("reads the OpenAI-shaped body from the Responses route", () => {
    expect(
      parseErrorBody({
        status: 400,
        error: {
          type: "error",
          code: "invalid_request_error",
          message: "Path: body.model - Required",
        },
        code: "invalid_request_error",
        type: "error",
      })
    ).toEqual({
      code: "invalid_request_error",
      message: "Path: body.model - Required",
    });
  });

  it("reads middleware string errors", () => {
    expect(parseErrorBody({ error: "Origin is required" })).toEqual({
      message: "Origin is required",
    });
  });

  it("returns nothing for unknown bodies", () => {
    expect(parseErrorBody("<html>")).toEqual({});
  });

  it("recognizes the server's full-conversation message", () => {
    expect(
      isConversationLimitMessage(
        "Too many messages. You cannot send more than 50 messages in this conversation."
      )
    ).toBe(true);
    expect(isConversationLimitMessage("Bad request")).toBe(false);
  });
});
