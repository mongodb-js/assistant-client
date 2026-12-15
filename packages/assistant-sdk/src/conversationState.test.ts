import { describe, expect, it } from "vitest";
import type { ResponseStreamEvent } from "@mongodb-js/assistant-protocol";
import {
  MAX_STORED_USER_MESSAGES,
  createConversationState,
  reduceConversation,
  toSnapshot,
  type ConversationEvent,
  type ConversationState,
} from "./conversationState.js";
import { AssistantError } from "./errors.js";
import type { AssistantMessage, ToolCall } from "./messages.js";

const MESSAGE_ID = "msg_assistant";

const userMessage = (text: string): AssistantMessage => ({
  id: `msg_${text}`,
  role: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: "complete",
  parts: [{ type: "text", text }],
  source: "typed",
  sources: [],
  promotions: [],
  followUps: [],
});

const turnStarted = (text = "Hi"): ConversationEvent => ({
  type: "turn-started",
  userMessage: userMessage(text),
  messageId: MESSAGE_ID,
  createdAt: "2026-01-01T00:00:01.000Z",
});

const streamEvent = (event: ResponseStreamEvent): ConversationEvent => ({
  type: "stream-event",
  messageId: MESSAGE_ID,
  event,
});

const toolCall: ToolCall = {
  id: "call_1",
  name: "list_clusters",
  source: "client",
  input: undefined,
  status: "running",
};

function reduceAll(
  events: readonly ConversationEvent[],
  state: ConversationState = createConversationState<never>({
    threadId: "thread_1",
    store: true,
  })
): ConversationState {
  return events.reduce(
    (current, event) => reduceConversation({ state: current, event }),
    state
  );
}

const streamingAnswer: ConversationEvent[] = [
  turnStarted(),
  { type: "round-started", messageId: MESSAGE_ID },
  streamEvent({
    type: "response.created",
    response: { id: "resp_1" },
  }),
  streamEvent({ type: "response.output_text.delta", delta: "Hello" }),
];

describe("reduceConversation", () => {
  it("opens a turn with the user message", () => {
    const snapshot = toSnapshot(reduceAll([turnStarted()]));

    expect(snapshot.status).toBe("submitted");
    expect(snapshot.messages).toEqual([
      userMessage("Hi"),
      expect.objectContaining({
        id: MESSAGE_ID,
        role: "assistant",
        status: "streaming",
        parts: [],
      }),
    ]);
  });

  it("applies stream events to the latest round", () => {
    const snapshot = toSnapshot(reduceAll(streamingAnswer));

    expect(snapshot.status).toBe("streaming");
    expect(snapshot.messages[1]).toMatchObject({
      responseId: "resp_1",
      parts: [{ type: "text", text: "Hello" }],
    });
  });

  it("marks text as being written only while it arrives", () => {
    const writing = reduceAll(streamingAnswer);
    const paused = reduceAll(
      [streamEvent({ type: "response.output_text.done", text: "Hello" })],
      writing
    );

    expect(toSnapshot(writing).messages[1]?.isWritingText).toBe(true);
    expect(toSnapshot(paused).messages[1]?.isWritingText).toBe(false);
  });

  it("waits for approval once the round's tools start", () => {
    const state = reduceAll([
      ...streamingAnswer,
      { type: "tool-call-added", messageId: MESSAGE_ID, toolCall },
      {
        type: "tool-call-updated",
        messageId: MESSAGE_ID,
        toolCallId: "call_1",
        patch: { status: "pending-approval", approval: { kind: "policy" } },
      },
    ]);
    expect(toSnapshot(state).status).toBe("streaming");

    const snapshot = toSnapshot(
      reduceAll([{ type: "tools-started", messageId: MESSAGE_ID }], state)
    );

    expect(snapshot.status).toBe("awaiting-approval");
    expect(snapshot.pendingApprovals).toEqual([
      { ...toolCall, status: "pending-approval", approval: { kind: "policy" } },
    ]);
  });

  it("keeps the first tool call and ignores updates to unknown ones", () => {
    const state = reduceAll([
      ...streamingAnswer,
      { type: "tool-call-added", messageId: MESSAGE_ID, toolCall },
    ]);

    const next = reduceAll(
      [
        {
          type: "tool-call-added",
          messageId: MESSAGE_ID,
          toolCall: { ...toolCall, name: "other" },
        },
        {
          type: "tool-call-updated",
          messageId: MESSAGE_ID,
          toolCallId: "call_unknown",
          patch: { status: "failed" },
        },
      ],
      state
    );

    expect(next.turn?.toolCalls).toEqual(state.turn?.toolCalls);
  });

  it("runs tools once the round's tools start", () => {
    const snapshot = toSnapshot(
      reduceAll([
        ...streamingAnswer,
        { type: "tool-call-added", messageId: MESSAGE_ID, toolCall },
        { type: "tools-started", messageId: MESSAGE_ID },
      ])
    );

    expect(snapshot.status).toBe("running-tools");
  });

  it("freezes the message when the turn finishes", () => {
    const state = reduceAll([
      ...streamingAnswer,
      streamEvent({
        type: "response.output_item.added",
        item: {
          type: "function_call",
          call_id: "skill_1",
          name: "skill",
          arguments: '{"skillName":"mongodb-query"}',
        },
      }),
      { type: "turn-finished", messageId: MESSAGE_ID, status: "stopped" },
    ]);

    expect(state.turn).toBeUndefined();
    expect(toSnapshot(state)).toMatchObject({
      status: "idle",
      messages: [
        userMessage("Hi"),
        {
          id: MESSAGE_ID,
          status: "stopped",
          parts: [
            { type: "text", text: "Hello" },
            { type: "skill", name: "mongodb-query", status: "complete" },
          ],
        },
      ],
    });
  });

  it("reports a failed turn until the next one starts", () => {
    const error = new AssistantError({ code: "server", message: "Down" });
    const failed = reduceAll([
      turnStarted(),
      { type: "turn-finished", messageId: MESSAGE_ID, status: "failed", error },
    ]);
    expect(toSnapshot(failed)).toMatchObject({ status: "error", error });

    const next = reduceAll([turnStarted("Again")], failed);

    expect(toSnapshot(next).error).toBeUndefined();
  });

  it("ignores events from a turn that is no longer running", () => {
    const finished = reduceAll([
      turnStarted(),
      { type: "turn-finished", messageId: MESSAGE_ID, status: "stopped" },
    ]);

    const late = reduceAll(
      [
        streamEvent({ type: "response.output_text.delta", delta: "late" }),
        { type: "tool-call-added", messageId: MESSAGE_ID, toolCall },
        { type: "prompt-stored", messageId: MESSAGE_ID },
        { type: "turn-finished", messageId: MESSAGE_ID, status: "complete" },
      ],
      finished
    );

    expect(late).toBe(finished);
  });

  const stoppedWithCall = (status: ToolCall["status"]): ConversationEvent[] => [
    turnStarted(),
    { type: "round-started", messageId: MESSAGE_ID },
    streamEvent({
      type: "response.output_item.added",
      item: {
        type: "function_call",
        call_id: toolCall.id,
        name: toolCall.name,
        arguments: "{}",
      },
    }),
    { type: "tool-call-added", messageId: MESSAGE_ID, toolCall },
    {
      type: "tool-call-updated",
      messageId: MESSAGE_ID,
      toolCallId: toolCall.id,
      patch: { status },
    },
    { type: "turn-finished", messageId: MESSAGE_ID, status: "stopped" },
  ];

  it("settles a cancelled call in a finished message", () => {
    const state = reduceAll([
      ...stoppedWithCall("cancelled"),
      {
        type: "tool-call-settled",
        messageId: MESSAGE_ID,
        toolCallId: toolCall.id,
        patch: { status: "succeeded", output: ["Cluster0"] },
      },
    ]);

    expect(state.messages[1].parts).toEqual([
      {
        type: "tool-call",
        toolCall: { ...toolCall, status: "succeeded", output: ["Cluster0"] },
      },
    ]);
  });

  it("does not settle a call that already finished, or one in another conversation", () => {
    const settled: ConversationEvent = {
      type: "tool-call-settled",
      messageId: MESSAGE_ID,
      toolCallId: toolCall.id,
      patch: { status: "succeeded" },
    };
    const failed = reduceAll(stoppedWithCall("failed"));

    expect(reduceAll([settled], failed).messages).toEqual(failed.messages);
    expect(reduceAll([settled]).messages).toEqual([]);
  });

  it("counts stored prompts toward the conversation limit", () => {
    const start = createConversationState<never>({
      threadId: "thread_1",
      store: true,
      storedUserMessages: MAX_STORED_USER_MESSAGES - 1,
    });

    const state = reduceAll(
      [turnStarted(), { type: "prompt-stored", messageId: MESSAGE_ID }],
      start
    );

    expect(state.storedUserMessages).toBe(MAX_STORED_USER_MESSAGES);
    expect(toSnapshot(state).conversationFull).toBe(true);
  });

  it("is never full when the conversation is not stored", () => {
    const state = createConversationState<never>({
      threadId: "thread_1",
      store: false,
      storedUserMessages: MAX_STORED_USER_MESSAGES,
    });

    expect(toSnapshot(state).conversationFull).toBe(false);
  });

  it("marks the conversation full when the server says so", () => {
    const error = new AssistantError({
      code: "conversation-limit",
      message: "Too many messages",
    });

    const state = reduceAll([
      turnStarted(),
      { type: "turn-finished", messageId: MESSAGE_ID, status: "failed", error },
    ]);

    expect(toSnapshot(state).conversationFull).toBe(true);
  });

  it("removes the latest user message and its answer", () => {
    const state = reduceAll([
      turnStarted("One"),
      { type: "turn-finished", messageId: MESSAGE_ID, status: "complete" },
      { type: "latest-turn-removed" },
    ]);

    expect(state.messages).toEqual([]);
    expect(reduceAll([{ type: "latest-turn-removed" }], state)).toBe(state);
  });

  it("records feedback on a message", () => {
    const state = reduceAll([
      ...streamingAnswer,
      { type: "turn-finished", messageId: MESSAGE_ID, status: "complete" },
      {
        type: "feedback-submitted",
        messageId: MESSAGE_ID,
        feedback: { rating: true, hasComment: false },
      },
    ]);

    expect(state.messages[1].feedback).toEqual({
      rating: true,
      hasComment: false,
    });
  });

  it("merges sources and keeps the latest verified answer across rounds", () => {
    const annotation = (url: string): ConversationEvent =>
      streamEvent({
        type: "response.output_text.annotation.added",
        annotation: { type: "url_citation", url, title: url },
      });
    const verifiedAnswer = streamEvent({
      type: "response.output_text.annotation.added",
      annotation: {
        type: "file_citation",
        file_id: "va_1",
        filename: "verified_answer",
      },
    });

    const snapshot = toSnapshot(
      reduceAll([
        ...streamingAnswer,
        annotation("https://mongodb.com/a"),
        verifiedAnswer,
        { type: "round-started", messageId: MESSAGE_ID },
        annotation("https://mongodb.com/a"),
        annotation("https://mongodb.com/b"),
      ])
    );

    expect(snapshot.messages[1]).toMatchObject({
      sources: [
        { url: "https://mongodb.com/a" },
        { url: "https://mongodb.com/b" },
      ],
      verifiedAnswer: { id: "va_1" },
    });
  });
});
