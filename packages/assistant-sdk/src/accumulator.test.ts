import { describe, expect, it } from "vitest";
import type { ResponseStreamEvent } from "@mongodb-js/assistant-protocol";
import {
  EMPTY_RESPONSE,
  applyResponseEvent,
  getReplayableItems,
  getResponseText,
  type ResponseState,
} from "./accumulator.js";

const ITEM_ADDED: ResponseStreamEvent = {
  type: "response.output_item.added",
  item: { type: "message", id: "msg_1", role: "assistant", content: [] },
};

function applyAll(events: readonly ResponseStreamEvent[]): ResponseState {
  return events.reduce(
    (state, event) => applyResponseEvent({ state, event }),
    EMPTY_RESPONSE
  );
}

describe("applyResponseEvent", () => {
  it("takes the text from output_text.done when no deltas streamed", () => {
    const state = applyAll([
      ITEM_ADDED,
      { type: "response.output_text.done", text: "Whole answer" },
    ]);

    expect(getResponseText(state)).toBe("Whole answer");
  });

  it("keeps streamed text over a later output_text.done", () => {
    const state = applyAll([
      ITEM_ADDED,
      { type: "response.output_text.delta", delta: "Streamed" },
      { type: "response.output_text.done", text: "Repeated earlier text" },
    ]);

    expect(getResponseText(state)).toBe("Streamed");
  });

  it("collects each suggested prompt once", () => {
    const suggestion = {
      type: "response.output_text.annotation.added",
      annotation: {
        type: "file_citation",
        file_id: "What next?",
        filename: "suggested_prompt",
      },
    } as const;

    expect(applyAll([suggestion, suggestion]).followUps).toEqual([
      "What next?",
    ]);
  });
});

describe("getReplayableItems", () => {
  it("replays client calls after the text before them, and skips skill calls", () => {
    const call = {
      type: "function_call",
      call_id: "call_1",
      name: "list_clusters",
      arguments: '{"projectId":"p1"}',
    } as const;
    const skill = {
      type: "function_call",
      call_id: "call_skill",
      name: "skill",
      arguments: '{"skillName":"indexes"}',
    } as const;
    const state = applyAll([
      ITEM_ADDED,
      { type: "response.output_text.delta", delta: "Checking." },
      { type: "response.output_item.added", item: skill },
      { type: "response.output_item.done", item: skill },
      { type: "response.output_item.added", item: { ...call, arguments: "" } },
      { type: "response.output_item.done", item: call },
    ]);

    expect(getReplayableItems(state)).toEqual([
      { role: "assistant", content: "Checking." },
      call,
    ]);
  });
});
