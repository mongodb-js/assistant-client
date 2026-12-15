import { describe, expect, it } from "vitest";
import { parseResponseStreamEvent } from "./streamEvents.js";

describe("parseResponseStreamEvent", () => {
  it("parses function call items, which share the response id", () => {
    expect(
      parseResponseStreamEvent({
        type: "response.output_item.added",
        output_index: 0,
        sequence_number: 3,
        item: {
          type: "function_call",
          id: "resp_1",
          call_id: "call_1",
          name: "skill",
          arguments: '{"skillName":"mongodb-schema-design"}',
          status: "in_progress",
        },
      })
    ).toMatchObject({
      type: "response.output_item.added",
      item: { type: "function_call", call_id: "call_1", name: "skill" },
    });
  });

  it("keeps the fields that route text events to their item", () => {
    const routing = { item_id: "msg_1", output_index: 1, content_index: 0 };
    expect(
      parseResponseStreamEvent({
        type: "response.output_text.delta",
        delta: "Hi",
        ...routing,
      })
    ).toEqual({ type: "response.output_text.delta", delta: "Hi", ...routing });
    expect(
      parseResponseStreamEvent({
        type: "response.output_text.annotation.added",
        annotation_index: 2,
        annotation: { type: "url_citation", url: "https://mongodb.com" },
        ...routing,
      })
    ).toMatchObject({ annotation_index: 2, ...routing });
  });

  it("keeps unknown item types instead of failing the event", () => {
    const item = { type: "web_search_call", id: "ws_1" };
    expect(
      parseResponseStreamEvent({ type: "response.output_item.done", item })
    ).toEqual({
      type: "response.output_item.done",
      item: { type: "unknown", raw: item },
    });
  });

  it.each(["constructor", "toString", "__proto__"])(
    "keeps an item typed %s as unknown",
    (type) => {
      const item = { type, id: "item_1" };
      expect(
        parseResponseStreamEvent({ type: "response.output_item.done", item })
      ).toEqual({
        type: "response.output_item.done",
        item: { type: "unknown", raw: item },
      });
    }
  );

  it("normalizes the server's nested error shape", () => {
    expect(
      parseResponseStreamEvent({
        type: "error",
        sequence_number: 9,
        error: {
          type: "server_error",
          code: "server_error",
          message: "Response timeout",
          param: null,
        },
      })
    ).toMatchObject({
      type: "error",
      error: { code: "server_error", message: "Response timeout" },
    });
  });

  it("normalizes OpenAI's top-level error shape", () => {
    expect(
      parseResponseStreamEvent({
        type: "error",
        code: "rate_limit_error",
        message: "Slow down",
      })
    ).toEqual({
      type: "error",
      error: { code: "rate_limit_error", message: "Slow down" },
    });
  });

  it("returns unknown for unrecognized events", () => {
    const raw = { type: "response.reasoning_summary_text.delta", delta: "hm" };
    expect(parseResponseStreamEvent(raw)).toEqual({ type: "unknown", raw });
  });

  it("parses usage on completed responses", () => {
    expect(
      parseResponseStreamEvent({
        type: "response.completed",
        response: { id: "r1", usage: { input_tokens: 10, output_tokens: 5 } },
      })
    ).toMatchObject({
      response: { usage: { input_tokens: 10, output_tokens: 5 } },
    });
  });
});
