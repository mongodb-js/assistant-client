import { describe, expect, it } from "vitest";
import {
  AssistantError,
  errorCodeForResponse,
  toAssistantError,
} from "./errors.js";

const REQUEST_ID = "req_1";

describe("errorCodeForResponse", () => {
  it.each([
    [401, "unauthorized"],
    [404, "bad-request"],
    [413, "request-too-large"],
    [429, "rate-limited"],
    [400, "bad-request"],
    [503, "server"],
  ])("maps HTTP %i to %s", (httpStatus, code) => {
    expect(errorCodeForResponse({ httpStatus, message: "Failed" })).toBe(code);
  });

  it("maps the server's not-found code to conversation-not-found", () => {
    expect(
      errorCodeForResponse({
        httpStatus: 404,
        code: "not_found_error",
        message: "Message not found",
      })
    ).toBe("conversation-not-found");
  });
});

describe("toAssistantError", () => {
  it("adds the request ID to an error that has none", () => {
    const error = new AssistantError({ code: "server", message: "Down" });

    expect(toAssistantError({ error, requestId: REQUEST_ID })).toMatchObject({
      code: "server",
      requestId: REQUEST_ID,
    });
  });

  it("reports any error as aborted once the signal aborts", () => {
    const controller = new AbortController();
    controller.abort();

    expect(
      toAssistantError({
        error: new AssistantError({ code: "network", message: "Failed" }),
        signal: controller.signal,
      }).code
    ).toBe("aborted");
  });

  it.each([
    ["an abort error", new DOMException("Timed out", "AbortError")],
    ["an aborted error", new AssistantError({ code: "aborted", message: "x" })],
  ])(
    "takes the given code for %s when the signal did not abort",
    (_, error) => {
      expect(
        toAssistantError({
          error,
          code: "network",
          signal: new AbortController().signal,
        })
      ).toMatchObject({ code: "network", retryable: true });
    }
  );

  it("takes the given code for an abort error without a signal", () => {
    expect(
      toAssistantError({
        error: new DOMException("Timed out", "AbortError"),
        code: "network",
      })
    ).toMatchObject({ code: "network", retryable: true });
  });

  it("wraps a thrown value that is not an Error", () => {
    expect(toAssistantError({ error: "boom", code: "network" })).toMatchObject({
      code: "network",
      message: "boom",
    });
  });
});
