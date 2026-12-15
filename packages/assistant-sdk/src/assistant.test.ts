import { CLIENT_REQUEST_ID_HEADER } from "@mongodb-js/assistant-protocol";
import { describe, expect, it, vi } from "vitest";
import {
  CONFIRMATION_TIMEOUT_MS,
  createAssistant,
  type SendOutcome,
} from "./assistant.js";
import { createAssistantClient, type Feedback } from "./client.js";
import type { AssistantEvent } from "./events.js";
import type { McpConnection } from "./mcp.js";
import { getMessageText, getToolCalls } from "./messages.js";
import { createFakeAssistantServer, type FakeStep } from "./testing/index.js";
import { eventNames, makeTestAssistant, waitForSnapshot } from "./testUtils.js";
import type { AssistantTool, ToolExecutionContext } from "./tools.js";
import { INTERRUPTED_REASON, MAX_TOOL_OUTPUT_LENGTH } from "./turnRunner.js";

const THREAD_ID_RE = /^thread_/;
const REQUEST_ID_RE = /^req_/;
const SNAKE_CASE_RE = /^[a-z]+(_[a-z]+)*$/;
const SECRET_RE = /secret/;
const INVALID_STATE_RE = /^Invalid initialState:.*messages\[0\]\.id/s;
const INVALID_PART_RE = /^Invalid initialState:.*messages\[0\]\.parts\[0\]/s;
const INVALID_LEDGER_RE =
  /^Invalid initialState:.*resume\.ledger\.history\[0\]/s;
const MISSING_SOURCES_RE = /^Invalid initialState:.*messages\[0\]\.sources/s;
const INVALID_FEEDBACK_RE = /^Invalid initialState:.*messages\[1\]\.feedback/s;
const ALREADY_SUBMITTED_RE = /already submitted/;
const TRUNCATED_RE =
  /^x{100000}\n\[Truncated: the output was over 100000 characters\.\]$/;

/** How the Responses route answers a continuation of a response it hasn't stored. */
const MESSAGE_NOT_FOUND_RESPONSE = {
  status: 404,
  body: { error: { code: "not_found_error", message: "Message not found" } },
};
const answer = (text: string): FakeStep[] => [{ type: "text", text }];
const callTool = (name: string, input: unknown = {}): FakeStep[] => [
  { type: "function_call", name, arguments: input, callId: `call_${name}` },
];

function makeTool(overrides: Partial<AssistantTool> = {}): AssistantTool {
  return {
    name: "list_clusters",
    description: "Lists clusters.",
    inputSchema: { type: "object" },
    strict: false,
    execute: async () => [{ name: "Cluster0" }],
    ...overrides,
  };
}

describe("createAssistant", () => {
  it("streams a turn into the snapshot", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Hello there!"), eventDelayMs: 1 },
    });
    const statuses = new Set<string>();
    assistant.subscribe(() => statuses.add(assistant.getSnapshot().status));

    await assistant.sendMessage({ text: "Hi", displayText: "👋" });

    const { messages, status, threadId } = assistant.getSnapshot();
    expect(threadId).toMatch(THREAD_ID_RE);
    expect(status).toBe("idle");
    expect([...statuses]).toEqual(["submitted", "streaming", "idle"]);
    expect(messages).toEqual([
      expect.objectContaining({
        role: "user",
        displayText: "👋",
        source: "typed",
        parts: [{ type: "text", text: "Hi" }],
      }),
      expect.objectContaining({
        role: "assistant",
        status: "complete",
        responseId: "resp_0",
        parts: [{ type: "text", text: "Hello there!" }],
      }),
    ]);
  });

  it("keeps the snapshot reference until the state changes", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Hello there!") },
    });
    const initial = assistant.getSnapshot();
    expect(assistant.getSnapshot()).toBe(initial);

    await assistant.sendMessage("Hi");

    const settled = assistant.getSnapshot();
    expect(settled).not.toBe(initial);
    expect(assistant.getSnapshot()).toBe(settled);
    expect(settled.messages[0]).toBe(assistant.getSnapshot().messages[0]);
  });

  it("sends the model, instructions and skill tags", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Done") },
      prepareTurn: () => ({ instructions: "Be brief." }),
      skills: { enabled: ["mongodb-query"] },
    });

    await assistant.sendMessage({
      text: "Write a query",
      skills: ["mongodb-query"],
    });
    await assistant.sendMessage({ text: "Again", instructions: "Be verbose." });

    const [first, second] = server.responseBodies();
    expect(first).toMatchObject({
      model: "mongodb-agent-latest",
      instructions: "Be brief.",
      store: false,
      skills: { clientEnabledSkills: ["mongodb-query"] },
    });
    expect(first.input).toEqual([
      { role: "user", content: "<skill>mongodb-query</skill> Write a query" },
    ]);
    expect(second.instructions).toBe("Be verbose.");
    expect(assistant.getSnapshot().messages[0].source).toBe("skill");
  });

  it("replays history when not stored", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: ({ index }) => answer(`Answer ${index}`) },
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");

    expect(server.responseBodies()[1].input).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Answer 0" },
      { role: "user", content: "Two" },
    ]);
  });

  it("continues a stored conversation from the previous response", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");

    expect(server.responseBodies()[1]).toMatchObject({
      store: true,
      previous_response_id: "resp_0",
      input: [{ role: "user", content: "Two" }],
    });
  });

  it("continues a stored conversation from a response the client stopped reading", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? slowAnswer("Slow") : answer("Ok"),
      },
      privacy: { store: true },
    });
    const sent = assistant.sendMessage("One");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });
    assistant.stop();
    await sent;

    await assistant.sendMessage("Two");

    expect(server.responseBodies()[1]).toMatchObject({
      previous_response_id: "resp_0",
    });
  });

  it("sends context as a developer message only when it changes", async () => {
    let context = "Page: /clusters";
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
      prepareTurn: () => ({ context }),
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");
    context = "Page: /data";
    await assistant.sendMessage("Three");

    expect(server.responseBodies().map(({ input }) => input)).toEqual([
      [
        { role: "developer", content: "Page: /clusters" },
        { role: "user", content: "One" },
      ],
      [{ role: "user", content: "Two" }],
      [
        { role: "developer", content: "Page: /data" },
        { role: "user", content: "Three" },
      ],
    ]);
  });

  it("tracks context from a stored turn the client stopped reading", async () => {
    let context = "Page: /clusters";
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 1 ? slowAnswer("Slow") : answer("Ok"),
      },
      privacy: { store: true },
      prepareTurn: () => ({ context }),
    });
    await assistant.sendMessage("One");
    context = "Page: /data";
    const stopped = assistant.sendMessage("Two");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });
    assistant.stop();
    await stopped;

    context = "Page: /clusters";
    await assistant.sendMessage("Three");

    expect(server.responseBodies()[2].input).toEqual([
      { role: "developer", content: "Page: /clusters" },
      { role: "user", content: "Three" },
    ]);
  });

  it("doesn't resend context after a turn without context", async () => {
    const contexts = ["Page: /clusters", undefined, "Page: /clusters"];
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
      prepareTurn: () => ({ context: contexts.shift() }),
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");
    await assistant.sendMessage("Three");

    expect(server.responseBodies().map(({ input }) => input)).toEqual([
      [
        { role: "developer", content: "Page: /clusters" },
        { role: "user", content: "One" },
      ],
      [{ role: "user", content: "Two" }],
      [{ role: "user", content: "Three" }],
    ]);
  });

  it("resends context after a turn that failed before it was sent", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? { status: 503, body: { error: "Down" } } : answer("Ok"),
      },
      privacy: { store: true },
      prepareTurn: () => ({ context: "Page: /clusters" }),
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");

    expect(server.responseBodies()[1].input).toEqual([
      { role: "developer", content: "Page: /clusters" },
      { role: "user", content: "Two" },
    ]);
  });

  it("keeps a turn without history out of the conversation", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: ({ index }) => answer(`Answer ${index}`) },
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage({ text: "Aside", includeHistory: false });
    await assistant.sendMessage("Two");

    const inputs = server.responseBodies().map(({ input }) => input);
    expect(inputs[1]).toEqual([{ role: "user", content: "Aside" }]);
    expect(inputs[2]).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Answer 0" },
      { role: "user", content: "Two" },
    ]);
  });

  it("truncates a tool output that is too long to send", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Done."),
      },
      prepareTurn: () => ({
        tools: [
          makeTool({
            execute: async () => "x".repeat(MAX_TOOL_OUTPUT_LENGTH + 1),
          }),
        ],
      }),
    });

    await assistant.sendMessage("List my clusters");

    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: expect.stringMatching(TRUNCATED_RE),
    });
  });

  it("restores a conversation with a tool call", async () => {
    const options = {
      server: {
        respond: ({ index }: { index: number }) =>
          index === 0 ? callTool("list_clusters") : answer("Done"),
      },
      prepareTurn: () => ({ tools: [makeTool()] }),
    };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("What clusters do I have?");
    const exported = JSON.parse(JSON.stringify(assistant.exportState()));

    const restored = makeTestAssistant({ ...options, initialState: exported });

    expect(
      getToolCalls(restored.assistant.getSnapshot().messages[1])
    ).toMatchObject([{ id: "call_list_clusters", status: "succeeded" }]);
  });

  it("runs a client tool and sends its output", async () => {
    const execute = vi.fn(async () => [{ name: "Cluster0" }]);
    const { assistant, server, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? callTool("list_clusters", { projectId: "p1" })
            : answer("You have Cluster0."),
      },
      prepareTurn: () => ({ tools: [makeTool({ execute })] }),
    });

    await assistant.sendMessage("What clusters do I have?");

    expect(execute).toHaveBeenCalledWith(
      { projectId: "p1" },
      expect.objectContaining({ toolCallId: "call_list_clusters" })
    );
    const [, message] = assistant.getSnapshot().messages;
    expect(getToolCalls(message)).toEqual([
      {
        id: "call_list_clusters",
        name: "list_clusters",
        source: "client",
        input: { projectId: "p1" },
        status: "succeeded",
        output: [{ name: "Cluster0" }],
      },
    ]);
    expect(server.responseBodies()[1].input.slice(-2)).toEqual([
      {
        type: "function_call",
        call_id: "call_list_clusters",
        name: "list_clusters",
        arguments: '{"projectId":"p1"}',
      },
      {
        type: "function_call_output",
        call_id: "call_list_clusters",
        output: '[{"name":"Cluster0"}]',
      },
    ]);
    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Tool Call Finished",
      "Assistant Response Generated",
    ]);
    expect(events.at(-1)).toMatchObject({
      tool_call_count: 1,
      response_id: "resp_1",
    });
  });

  it("reports a failing tool to the model", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Sorry."),
      },
      prepareTurn: () => ({
        tools: [
          makeTool({
            execute: async () => {
              throw new Error("Atlas is down");
            },
          }),
        ],
      }),
    });

    await assistant.sendMessage("List clusters");

    const [toolCall] = getToolCalls(assistant.getSnapshot().messages[1]);
    expect(toolCall).toMatchObject({
      status: "failed",
      error: "Atlas is down",
    });
    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: '{"error":"Atlas is down"}',
    });
  });

  it.each([
    ["the tool", { requiresApproval: true }, {}],
    ["the policy", {}, { approvals: { requireApproval: ["list_clusters"] } }],
  ])(
    "waits for approval required by %s",
    async (_label, toolOverrides, options) => {
      const execute = vi.fn(async () => "ok");
      const { assistant, events } = makeTestAssistant({
        server: {
          respond: ({ index }) =>
            index === 0 ? callTool("list_clusters") : answer("Done"),
        },
        prepareTurn: () => ({
          tools: [makeTool({ ...toolOverrides, execute })],
        }),
        ...options,
      });

      const sent = assistant.sendMessage("List clusters");
      const { pendingApprovals, status } = await waitForSnapshot({
        assistant,
        predicate: ({ status }) => status === "awaiting-approval",
      });

      expect(status).toBe("awaiting-approval");
      expect(pendingApprovals).toEqual([
        expect.objectContaining({
          id: "call_list_clusters",
          status: "pending-approval",
          approval: { kind: "policy" },
        }),
      ]);
      expect(execute).not.toHaveBeenCalled();

      assistant.respondToApproval("call_list_clusters", { type: "approve" });
      await sent;

      expect(execute).toHaveBeenCalledOnce();
      expect(eventNames(events)).toEqual(
        expect.arrayContaining([
          "Assistant Tool Approval Shown",
          "Assistant Tool Approval Decided",
        ])
      );
      expect(
        events.find(({ name }) => name === "Assistant Tool Approval Shown")
      ).toMatchObject({ tool_name: "list_clusters", tool_source: "client" });
    }
  );

  it("tells the model when the user rejects a call", async () => {
    const execute = vi.fn(async () => "ok");
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok, I won't."),
      },
      prepareTurn: () => ({
        tools: [makeTool({ requiresApproval: true, execute })],
      }),
    });

    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ pendingApprovals }) => pendingApprovals.length > 0,
    });
    assistant.respondToApproval("call_list_clusters", { type: "reject" });
    await sent;

    expect(execute).not.toHaveBeenCalled();
    const [toolCall] = getToolCalls(assistant.getSnapshot().messages[1]);
    expect(toolCall.status).toBe("rejected");
    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: '{"error":"The user rejected this tool call."}',
    });
  });

  it("fails a call to a tool it does not have", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("drop_database") : answer("Ok"),
      },
    });

    await assistant.sendMessage("Drop it");

    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: 'The tool "drop_database" is not available.',
    });
  });

  it("stops after the tool step limit", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({ tools: [makeTool()] }),
      maxToolSteps: 2,
    });

    await assistant.sendMessage("Loop");

    const { status, error, messages } = assistant.getSnapshot();
    expect(status).toBe("error");
    expect(error).toMatchObject({ code: "tool-step-limit", retryable: false });
    expect(messages[1].status).toBe("failed");
    expect(server.responseBodies()).toHaveLength(3);
  });

  it("doesn't ask to approve a call past the tool step limit", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
      maxToolSteps: 0,
    });

    await assistant.sendMessage("Loop");

    expect(assistant.getSnapshot().error).toMatchObject({
      code: "tool-step-limit",
    });
    expect(eventNames(events)).not.toContain("Assistant Tool Approval Shown");
  });

  it("stops a turn and cancels its running tools", async () => {
    const { assistant, server, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Next"),
      },
      prepareTurn: () => ({
        tools: [makeTool({ execute: () => new Promise(() => undefined) })],
      }),
    });

    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });
    assistant.stop();
    await sent;

    const { messages, status } = assistant.getSnapshot();
    expect(status).toBe("idle");
    expect(messages[1].status).toBe("stopped");
    expect(getToolCalls(messages[1])[0].status).toBe("cancelled");
    expect(eventNames(events)).toContain("Assistant Response Stopped");

    await assistant.sendMessage("Next");
    expect(server.responseBodies()[1].input).toEqual(
      expect.arrayContaining([
        {
          type: "function_call_output",
          call_id: "call_list_clusters",
          output:
            '{"error":"The user stopped the response before this tool finished."}',
        },
      ])
    );
  });

  it("replaces a running turn with a new message", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? [
                { type: "text", text: "Slow" },
                { type: "delay", ms: 1000 },
              ]
            : answer("Fast"),
      },
    });

    const first = assistant.sendMessage("One");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });
    await assistant.sendMessage("Two");
    await first;

    expect(
      assistant
        .getSnapshot()
        .messages.map((message) => [message.role, message.status])
    ).toEqual([
      ["user", "complete"],
      ["assistant", "stopped"],
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
  });

  it("retries the latest message and rewinds stateless history", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 1 ? { status: 503, body: { error: "Down" } } : answer("Ok"),
      },
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage({ text: "Two", displayText: "2" });
    expect(assistant.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "server", retryable: true },
    });

    await assistant.retry();

    expect(server.responseBodies()[2].input).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Ok" },
      { role: "user", content: "Two" },
    ]);
    const { messages, status } = assistant.getSnapshot();
    expect(status).toBe("idle");
    expect(messages).toHaveLength(4);
    expect(messages[2].displayText).toBe("2");
  });

  it("starts a new conversation", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("One");
    const { threadId } = assistant.getSnapshot();

    assistant.newConversation();
    await assistant.sendMessage("Two");

    expect(assistant.getSnapshot().threadId).not.toBe(threadId);
    expect(assistant.getSnapshot().messages).toHaveLength(2);
  });

  it("submits feedback once per message", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
    });
    await assistant.sendMessage("One");
    const [, message] = assistant.getSnapshot().messages;

    await assistant.submitFeedback(message.id, {
      rating: true,
      comment: "Great",
    });

    expect(assistant.getSnapshot().messages[1].feedback).toEqual({
      rating: true,
      hasComment: true,
    });
    expect(server.requests.at(-1)?.path).toBe(
      "/conversations/messages/resp_0/feedback"
    );
    await expect(
      assistant.submitFeedback(message.id, { rating: false })
    ).rejects.toMatchObject({ code: "bad-request" });
  });

  it("rejects a second feedback submission while the first is in flight", async () => {
    const { assistant, server, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("One");
    const [, message] = assistant.getSnapshot().messages;

    const first = assistant.submitFeedback(message.id, { rating: true });
    const second = assistant.submitFeedback(message.id, { rating: true });

    await expect(second).rejects.toMatchObject({ code: "bad-request" });
    await first;
    expect(
      server.requests.filter(({ path }) => path.endsWith("/feedback"))
    ).toHaveLength(1);
    expect(
      eventNames(events).filter(
        (name) => name === "Assistant Feedback Submitted"
      )
    ).toHaveLength(1);
  });

  it("allows feedback again after a failed submission", async () => {
    let failFeedback = true;
    const { assistant } = makeTestAssistant({
      server: {
        respond: () => answer("Ok"),
        failWith: ({ path }) =>
          failFeedback && path.endsWith("/feedback") ? 500 : undefined,
      },
    });
    await assistant.sendMessage("One");
    const [, message] = assistant.getSnapshot().messages;

    await expect(
      assistant.submitFeedback(message.id, { rating: true })
    ).rejects.toMatchObject({ code: "server" });
    failFeedback = false;
    await assistant.submitFeedback(message.id, { rating: true });

    expect(assistant.getSnapshot().messages[1].feedback).toEqual({
      rating: true,
      hasComment: false,
    });
  });

  it.each([
    [undefined, { comment: "Great" }, true],
    [false, { comment: "Great" }, false],
    [true, {}, undefined],
  ])(
    "with storeFeedbackComments %s and %o sends override %s",
    async (storeFeedbackComments, feedback, override) => {
      const { assistant, server } = makeTestAssistant({
        server: { respond: () => answer("Ok") },
        privacy: { storeFeedbackComments },
      });
      await assistant.sendMessage("One");

      await assistant.submitFeedback(assistant.getSnapshot().messages[1].id, {
        rating: false,
        ...feedback,
      });

      expect(server.requests.at(-1)?.body).toEqual({
        rating: false,
        ...feedback,
        alwaysStoreCommentOverride: override,
      });
    }
  );

  it("marks the conversation full when the server says so", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: () => ({
          status: 400,
          body: {
            error: {
              message:
                "Too many messages. You cannot send more than 50 messages in this conversation.",
            },
          },
        }),
      },
      privacy: { store: true },
    });

    await assistant.sendMessage("One");

    expect(assistant.getSnapshot()).toMatchObject({
      conversationFull: true,
      error: { code: "conversation-limit" },
    });
  });

  it("restores an exported conversation", async () => {
    const options = {
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
    };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("One");
    const exported = JSON.parse(JSON.stringify(assistant.exportState()));

    const restored = makeTestAssistant({ ...options, initialState: exported });
    await restored.assistant.sendMessage("Two");

    expect(restored.assistant.getSnapshot().threadId).toBe(exported.threadId);
    expect(restored.assistant.getSnapshot().messages).toHaveLength(4);
    expect(restored.server.responseBodies()[0].previous_response_id).toBe(
      "resp_0"
    );
  });

  it("keeps feedback across export and restore", async () => {
    const options = { server: { respond: () => answer("Ok") } };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("One");
    const messageId = assistant.getSnapshot().messages[1].id;
    await assistant.submitFeedback(messageId, { rating: true, comment: "Ok" });
    const exported = JSON.parse(JSON.stringify(assistant.exportState()));

    const restored = makeTestAssistant({ ...options, initialState: exported });

    expect(restored.assistant.getSnapshot().messages[1].feedback).toEqual({
      rating: true,
      hasComment: true,
    });
    await expect(
      restored.assistant.submitFeedback(messageId, { rating: false })
    ).rejects.toThrow(ALREADY_SUBMITTED_RE);
    expect(restored.server.requests).toHaveLength(0);
  });

  it("prepares every turn from the host's current state", async () => {
    let page = "clusters";
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      privacy: { store: true, trace: "full" },
      prepareTurn: () => ({
        instructions: `Help with ${page}.`,
        tools: page === "clusters" ? [makeTool()] : [],
        privacy: { sensitiveStorage: page === "data" },
      }),
    });

    await assistant.sendMessage("One");
    page = "data";
    await assistant.sendMessage("Two");

    const [first, second] = server.responseBodies();
    expect(first).toMatchObject({
      instructions: "Help with clusters.",
      tools: [expect.objectContaining({ name: "list_clusters" })],
      store: true,
      metadata: { trace: "full", sensitive_storage: "false" },
    });
    expect(second).toMatchObject({
      instructions: "Help with data.",
      store: true,
      metadata: { trace: "full", sensitive_storage: "true" },
    });
    expect(second.tools).toBeUndefined();
  });

  it("sends nothing when prepareTurn cancels the turn", async () => {
    const { assistant, server, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () => false,
    });

    await assistant.sendMessage("Hi");

    expect(server.requests).toHaveLength(0);
    expect(events).toEqual([]);
    expect(assistant.getSnapshot()).toMatchObject({
      status: "idle",
      messages: [],
    });
  });

  it("shows the turn as submitted while it prepares", async () => {
    let finishPreparing: (turn: false) => void = () => undefined;
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () => new Promise((resolve) => (finishPreparing = resolve)),
    });

    const sent = assistant.sendMessage("Hi");
    const preparing = await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "submitted",
    });
    finishPreparing(false);
    await sent;

    expect(preparing.messages).toEqual([]);
    expect(assistant.getSnapshot().status).toBe("idle");
  });

  it("stops a turn while it prepares", async () => {
    const signals: AbortSignal[] = [];
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: ({ signal }) => {
        signals.push(signal);
        return new Promise(() => undefined);
      },
    });

    const sent = assistant.sendMessage("Hi");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "submitted",
    });
    assistant.stop();
    await sent;

    expect(signals[0].aborted).toBe(true);
    expect(server.requests).toHaveLength(0);
    expect(assistant.getSnapshot()).toMatchObject({
      status: "idle",
      messages: [],
    });
  });

  it("fails the turn when prepareTurn throws, and retries it", async () => {
    let shouldThrow = true;
    const prepareTurn = vi.fn(({ isRetry }: { isRetry: boolean }) => {
      if (shouldThrow) throw new Error("Opt-in check failed");
      return { instructions: isRetry ? "Retried." : "First." };
    });
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn,
    });

    await assistant.sendMessage({ text: "Hi", displayText: "Hello" });
    expect(assistant.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "bad-request", message: "Opt-in check failed" },
      messages: [
        { role: "user", displayText: "Hello" },
        { role: "assistant", status: "failed" },
      ],
    });

    shouldThrow = false;
    await assistant.retry();

    expect(prepareTurn.mock.calls.map(([turn]) => turn.isRetry)).toEqual([
      false,
      true,
    ]);
    expect(server.responseBodies()[0].instructions).toBe("Retried.");
    expect(assistant.getSnapshot().messages).toEqual([
      expect.objectContaining({ role: "user", displayText: "Hello" }),
      expect.objectContaining({ role: "assistant", status: "complete" }),
    ]);
  });

  it("sends its entrypoint and reports it on events", async () => {
    const { assistant, server, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      entrypoint: "atlas-overview-assistant",
    });

    await assistant.sendMessage("Hi");

    expect(server.requests[0].headers.get("X-Assistant-Entrypoint")).toBe(
      "atlas-overview-assistant"
    );
    expect(new Set(events.map(({ entrypoint }) => entrypoint))).toEqual(
      new Set(["atlas-overview-assistant"])
    );
  });

  it("collects sources, promotions and follow-ups across rounds", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? [
                {
                  type: "references",
                  references: [{ url: "https://mongodb.com/a", title: "A" }],
                },
                ...callTool("list_clusters"),
              ]
            : [
                { type: "text", text: "Done" },
                {
                  type: "references",
                  references: [
                    { url: "https://mongodb.com/a", title: "A" },
                    { url: "https://mongodb.com/b", title: "B" },
                  ],
                },
                { type: "suggested_prompts", prompts: ["What next?"] },
              ],
      },
      prepareTurn: () => ({ tools: [makeTool()] }),
    });

    await assistant.sendMessage("Hi");

    const [, message] = assistant.getSnapshot().messages;
    expect(message.sources.map(({ title }) => title)).toEqual(["A", "B"]);
    expect(message.followUps).toEqual(["What next?"]);
    expect(getMessageText(message)).toBe("Done");
  });

  it("tracks UI events with the thread", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });

    assistant.track({ name: "Assistant Fullscreen Toggled", expanded: true });

    expect(events).toEqual([
      expect.objectContaining({
        name: "Assistant Fullscreen Toggled",
        expanded: true,
        thread_id: assistant.getSnapshot().threadId,
      }),
    ]);
  });

  it("tracks a message's UI events with its response and metadata", async () => {
    type Meta = { connectionId: string };
    const tracked: { event: AssistantEvent; metadata?: Meta }[] = [];
    const server = createFakeAssistantServer({ respond: () => answer("Ok") });
    const client = createAssistantClient<Meta>({
      surface: "compass",
      fetch: server.fetch,
      onEvent: (event, { messageMetadata }) => {
        if (event.name === "Assistant Item Copied") {
          tracked.push({ event, metadata: messageMetadata });
        }
      },
    });
    const assistant = createAssistant({ client });
    await assistant.sendMessage({
      text: "Hi",
      metadata: { connectionId: "c1" },
    });

    assistant.track(
      { name: "Assistant Item Copied", item_copied: "message" },
      { messageId: assistant.getSnapshot().messages[1].id }
    );

    expect(tracked).toEqual([
      {
        event: expect.objectContaining({ response_id: "resp_0" }),
        metadata: { connectionId: "c1" },
      },
    ]);
  });

  it("saves the answer before reporting it, so onEvent can give feedback", async () => {
    const feedback: Promise<void>[] = [];
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      clientOptions: {
        onEvent: ({ name }) => {
          if (name !== "Assistant Response Generated") return;
          const [, message] = assistant.getSnapshot().messages;
          feedback.push(assistant.submitFeedback(message.id, { rating: true }));
        },
      },
    });

    await assistant.sendMessage("Hi");
    await Promise.all(feedback);

    expect(feedback).toHaveLength(1);
    expect(server.requests.at(-1)?.path).toBe(
      "/conversations/messages/resp_0/feedback"
    );
  });

  it("reports a stopped turn", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => slowAnswer("Slow") },
    });
    const sent = assistant.sendMessage("Hi");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });

    assistant.stop();
    await sent;

    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Stopped",
    ]);
  });

  it("reports a failed turn with its error", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => ({ status: 503, body: { error: "Down" } }) },
    });

    await assistant.sendMessage("Hi");

    expect(events.at(-1)).toMatchObject({
      name: "Assistant Response Failed",
      error_code: "server",
      retryable: true,
      http_status: 503,
      request_id: expect.stringMatching(REQUEST_ID_RE),
    });
  });

  it("reports the response and request IDs on a generated response", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });

    await assistant.sendMessage("Hi");

    expect(events.at(-1)).toMatchObject({
      name: "Assistant Response Generated",
      response_id: "resp_0",
      request_id: expect.stringMatching(REQUEST_ID_RE),
    });
  });

  it("passes the message's metadata with its feedback event", async () => {
    type Meta = { connectionId: string };
    const metadataByEvent: unknown[] = [];
    const server = createFakeAssistantServer({ respond: () => answer("Ok") });
    const client = createAssistantClient<Meta>({
      surface: "compass",
      fetch: server.fetch,
      onEvent: ({ name }, { messageMetadata }) => {
        if (name === "Assistant Feedback Submitted") {
          metadataByEvent.push(messageMetadata);
        }
      },
    });
    const assistant = createAssistant({ client });
    await assistant.sendMessage({
      text: "Hi",
      metadata: { connectionId: "c1" },
    });

    await assistant.submitFeedback(assistant.getSnapshot().messages[1].id, {
      rating: true,
    });

    expect(metadataByEvent).toEqual([{ connectionId: "c1" }]);
  });

  it("reports where a prompt came from and how long it is", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });

    await assistant.sendMessage({
      text: "Explain Atlas Search",
      source: "suggested",
      suggestedPromptId: "search",
      entryPointId: "banner",
    });

    expect(events[0]).toMatchObject({
      name: "Assistant Prompt Submitted",
      source: "suggested",
      suggested_prompt_id: "search",
      entry_point_id: "banner",
      user_input_length: "Explain Atlas Search".length,
      is_retry: false,
    });
  });

  it("reports whether a prompt was retried", async () => {
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? { status: 503, body: { error: "Down" } } : answer("Ok"),
      },
    });

    await assistant.sendMessage("Explain Atlas Search");
    await assistant.retry();

    expect(
      events
        .filter((event) => event.name === "Assistant Prompt Submitted")
        .map((event) => "is_retry" in event && event.is_retry)
    ).toEqual([false, true]);
  });

  it("emits event properties in snake_case", async () => {
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok"),
      },
      prepareTurn: () => ({ tools: [makeTool()] }),
      privacy: { store: true },
    });

    await assistant.sendMessage({ text: "Clusters?", entryPointId: "banner" });
    await assistant.submitFeedback(assistant.getSnapshot().messages[1].id, {
      rating: true,
      comment: "Great",
    });
    assistant.track({
      name: "Assistant Promotion Shown",
      promotion_id: "course:Indexing",
      promotion_type: "course",
    });
    assistant.newConversation();

    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Tool Call Finished",
      "Assistant Response Generated",
      "Assistant Feedback Submitted",
      "Assistant Promotion Shown",
      "Assistant New Chat Started",
    ]);
    const keys = events.flatMap((event) => Object.keys(event));
    expect(keys.filter((key) => !SNAKE_CASE_RE.test(key))).toEqual([]);
  });

  it("keeps prompt, answer, context, tool and comment content out of events", async () => {
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? callTool("list_clusters", { project: "secret-project" })
            : answer("secret-answer"),
      },
      prepareTurn: () => ({
        context: "secret-context",
        tools: [makeTool({ execute: async () => "secret-output" })],
      }),
      privacy: { store: true },
    });

    await assistant.sendMessage("secret-prompt");
    await assistant.submitFeedback(assistant.getSnapshot().messages[1].id, {
      rating: false,
      comment: "secret-comment",
    });

    expect(JSON.stringify(events)).not.toMatch(SECRET_RE);
  });

  it("filters listed skills to the enabled ones", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: () => answer("Ok"),
        skillCatalog: [{ name: "a" }, { name: "b" }],
      },
      skills: { enabled: ["b"] },
    });

    expect(await assistant.listSkills()).toEqual([{ name: "b" }]);
  });

  it("sends the reject reason to the model", async () => {
    const { assistant, server, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok."),
      },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
    });

    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });
    assistant.respondToApproval("call_list_clusters", {
      type: "reject",
      reason: "Atlas sign-in failed. Do not retry.",
    });
    await sent;

    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: '{"error":"Atlas sign-in failed. Do not retry."}',
    });
    expect(
      events.find(({ name }) => name === "Assistant Tool Approval Decided")
    ).toMatchObject({ decision: "reject" });
  });

  it("rejects a pending approval when a new message replaces the turn", async () => {
    const execute = vi.fn(async () => "ok");
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Sure."),
      },
      prepareTurn: () => ({
        tools: [makeTool({ requiresApproval: true, execute })],
      }),
    });

    const first = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });
    await assistant.sendMessage("Never mind, explain indexes");
    await first;

    expect(execute).not.toHaveBeenCalled();
    const [, interrupted] = assistant.getSnapshot().messages;
    expect(interrupted.status).toBe("stopped");
    expect(getToolCalls(interrupted)[0].status).toBe("rejected");
    expect(server.responseBodies()[1].input).toContainEqual({
      type: "function_call_output",
      call_id: "call_list_clusters",
      output: JSON.stringify({ error: INTERRUPTED_REASON }),
    });
  });

  it("tells the model about a rejection made while the response was still streaming", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? [...callTool("list_clusters"), { type: "delay", ms: 1000 }]
            : answer("Sure."),
      },
      privacy: { store: true },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
    });

    const first = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status, pendingApprovals }) =>
        status === "streaming" && pendingApprovals.length > 0,
    });
    await assistant.sendMessage("Never mind");
    await first;

    expect(server.responseBodies()[1].previous_response_id).toBe("resp_0");
    expect(server.responseBodies()[1].input).toContainEqual({
      type: "function_call_output",
      call_id: "call_list_clusters",
      output: JSON.stringify({ error: INTERRUPTED_REASON }),
    });
  });

  it("cancels a call that waits for approval when the turn stops", async () => {
    const execute = vi.fn(async () => "ok");
    const { assistant } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({
        tools: [makeTool({ requiresApproval: true, execute })],
      }),
    });
    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });

    assistant.stop();

    expect(await sent).toBe("stopped");
    expect(execute).not.toHaveBeenCalled();
    const [, message] = assistant.getSnapshot().messages;
    expect(getToolCalls(message)[0].status).toBe("cancelled");
    expect(assistant.getSnapshot().pendingApprovals).toEqual([]);
  });

  it("keeps message metadata on messages, tools, events and exports", async () => {
    type Meta = { connectionId: string };
    const execute = vi.fn(
      async (_input: unknown, _context: ToolExecutionContext<Meta>) => "ok"
    );
    const eventMetadata: unknown[] = [];
    const server = createFakeAssistantServer({
      respond: ({ index }) =>
        index === 0 ? callTool("list_clusters") : answer("Done."),
    });
    const client = createAssistantClient<Meta>({
      surface: "compass",
      fetch: server.fetch,
      onEvent: ({ name }, { messageMetadata }) => {
        if (name === "Assistant Tool Call Finished") {
          eventMetadata.push(messageMetadata);
        }
      },
    });
    const prepareTurn = vi.fn(() => ({
      tools: [makeTool({ execute })],
      metadata: { connectionId: "active" },
    }));
    const assistant = createAssistant({ client, prepareTurn });

    await assistant.sendMessage({
      text: "Diagnose",
      metadata: { connectionId: "failed" },
    });
    await assistant.retry();
    await assistant.sendMessage("Next");

    const messages = assistant.getSnapshot().messages;
    expect(messages.map(({ metadata }) => metadata)).toEqual([
      { connectionId: "failed" },
      { connectionId: "failed" },
      { connectionId: "active" },
      { connectionId: "active" },
    ]);
    expect(execute.mock.calls[0][1].messageMetadata).toEqual({
      connectionId: "failed",
    });
    expect(eventMetadata[0]).toEqual({ connectionId: "failed" });
    expect(prepareTurn).toHaveBeenCalledTimes(3);
    expect(
      JSON.parse(JSON.stringify(assistant.exportState())).messages[0].metadata
    ).toEqual({ connectionId: "failed" });
    expect(JSON.stringify(server.responseBodies())).not.toContain("failed");
  });

  it("fails a turn that uses a reserved tool name", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () => ({ tools: [makeTool({ name: "search_content" })] }),
    });

    await assistant.sendMessage("Hi");

    expect(server.requests).toHaveLength(0);
    expect(assistant.getSnapshot().error).toMatchObject({
      code: "bad-request",
      message: 'The tool name "search_content" is reserved by the server.',
    });
  });

  it("reports a new chat with the messages it replaced", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    const isNewConversation = ({ name }: { name: string }) =>
      name === "Assistant New Chat Started";

    await assistant.sendMessage("One");
    expect(events.filter(isNewConversation)).toEqual([]);

    const { threadId: previousThreadId } = assistant.getSnapshot();
    assistant.newConversation();

    const { threadId } = assistant.getSnapshot();
    expect(threadId).not.toBe(previousThreadId);
    expect(events.filter(isNewConversation)).toEqual([
      expect.objectContaining({ message_count: 2, thread_id: threadId }),
    ]);
  });

  it("retries the last message of a restored conversation", async () => {
    const options = { server: { respond: () => answer("Ok") } };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage({
      text: "One",
      displayText: "1",
      skills: ["mongodb-query"],
    });
    const exported = JSON.parse(JSON.stringify(assistant.exportState()));

    const restored = makeTestAssistant({ ...options, initialState: exported });
    await restored.assistant.retry();

    expect(restored.server.responseBodies()[0].input).toEqual([
      { role: "user", content: "<skill>mongodb-query</skill> One" },
    ]);
    expect(restored.assistant.getSnapshot().messages).toEqual([
      expect.objectContaining({ role: "user", displayText: "1" }),
      expect.objectContaining({ role: "assistant", status: "complete" }),
    ]);
  });

  it("retries a stored message saved without its turn", async () => {
    const options = {
      server: { respond: () => answer("Ok") },
      privacy: { store: true },
    };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage({ text: "One", displayText: "1" });
    const exported = assistant.exportState();
    const restored = makeTestAssistant({
      ...options,
      initialState: {
        ...exported,
        resume:
          exported.resume instanceof Object
            ? { ...exported.resume, lastTurn: undefined }
            : undefined,
      },
    });
    await restored.assistant.retry();

    expect(restored.server.responseBodies()[0].input).toEqual([
      { role: "user", content: "One" },
    ]);
    expect(restored.assistant.getSnapshot().messages[0].displayText).toBe("1");
  });

  it("retries a message saved without any resume state", async () => {
    const options = { server: { respond: () => answer("Ok") } };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("One");
    const { resume: _, ...exported } = assistant.exportState();
    const restored = makeTestAssistant({ ...options, initialState: exported });

    expect(await restored.assistant.retry()).toBe("complete");
    expect(restored.server.responseBodies()[0].input).toEqual([
      { role: "user", content: "One" },
    ]);
    expect(restored.assistant.getSnapshot().messages).toHaveLength(2);
  });

  it("does not retry a stateless message saved without its turn", async () => {
    const options = { server: { respond: () => answer("Ok") } };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("One");
    const exported = assistant.exportState();
    const restored = makeTestAssistant({
      ...options,
      initialState: {
        ...exported,
        resume:
          exported.resume instanceof Object
            ? { ...exported.resume, lastTurn: undefined }
            : undefined,
      },
    });

    expect(await restored.assistant.retry()).toBe("cancelled");
    expect(restored.server.responseBodies()).toHaveLength(0);
    expect(restored.assistant.getSnapshot().messages).toHaveLength(2);
  });

  it("rejects a saved conversation that is not valid", () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    const exported = { ...assistant.exportState(), messages: [{ id: 1 }] };

    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: JSON.parse(JSON.stringify(exported)),
      })
    ).toThrow(INVALID_STATE_RE);
  });

  it.each([
    ["without text", { type: "text" }],
    ["with text that is not a string", { type: "text", text: {} }],
    ["of an unknown type", { type: "image" }],
  ])("rejects a saved message part %s", async (_, part) => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("Hi");
    const exported = assistant.exportState();
    const [userMessage, ...rest] = exported.messages;

    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: JSON.parse(
          JSON.stringify({
            ...exported,
            messages: [{ ...userMessage, parts: [part] }, ...rest],
          })
        ),
      })
    ).toThrow(INVALID_PART_RE);
  });

  it("rejects saved feedback that is not valid", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("Hi");
    const exported = assistant.exportState();
    const [userMessage, answerMessage] = exported.messages;

    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: JSON.parse(
          JSON.stringify({
            ...exported,
            messages: [userMessage, { ...answerMessage, feedback: "positive" }],
          })
        ),
      })
    ).toThrow(INVALID_FEEDBACK_RE);
  });

  it("rejects saved history items that are not valid input", () => {
    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: {
          version: 1,
          threadId: "thread_restored",
          messages: [],
          resume: {
            store: false,
            storedUserMessages: 0,
            ledger: { history: [{}] },
          },
        },
      })
    ).toThrow(INVALID_LEDGER_RE);
  });

  it("rejects saved messages without their annotations", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("Hi");
    const { messages, ...exported } = assistant.exportState();
    const withoutSources = messages.map(({ sources: _, ...rest }) => rest);

    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: JSON.parse(
          JSON.stringify({ ...exported, messages: withoutSources })
        ),
      })
    ).toThrow(MISSING_SOURCES_RE);
  });

  it("rejects a saved conversation from another version", () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    const exported = { ...assistant.exportState(), version: 2 };

    expect(() =>
      makeTestAssistant({
        server: { respond: () => answer("Ok") },
        initialState: JSON.parse(JSON.stringify(exported)),
      })
    ).toThrow("Unsupported conversation version 2.");
  });

  it("does not take feedback on a message without a response", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("One");
    const [userMessage] = assistant.getSnapshot().messages;

    await expect(
      assistant.submitFeedback(userMessage.id, { rating: true })
    ).rejects.toMatchObject({ code: "bad-request" });
  });

  it("fails a call whose input is not valid JSON", async () => {
    const execute = vi.fn(async () => "ok");
    let requestCount = 0;
    const sse = (events: object[]) =>
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    const response = { id: "resp_1" };
    const fetch: typeof globalThis.fetch = async () => {
      requestCount++;
      const item = {
        type: "function_call",
        call_id: "call_1",
        name: "list_clusters",
        arguments: '{"projectId":',
      };
      return new Response(
        sse(
          requestCount === 1
            ? [
                { type: "response.created", response },
                { type: "response.output_item.added", item },
                { type: "response.output_item.done", item },
                { type: "response.completed", response },
              ]
            : [
                { type: "response.created", response },
                { type: "response.completed", response },
              ]
        )
      );
    };
    const assistant = createAssistant({
      client: createAssistantClient({ surface: "docs", fetch }),
      prepareTurn: () => ({ tools: [makeTool({ execute })] }),
    });

    await assistant.sendMessage("List clusters");

    expect(execute).not.toHaveBeenCalled();
    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: "The tool input is not valid JSON.",
    });
  });

  it("doesn't ask to approve a call whose input is not valid JSON", async () => {
    const execute = vi.fn(async () => "ok");
    const sse = (events: object[]) =>
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    const response = { id: "resp_1" };
    const item = {
      type: "function_call",
      call_id: "call_1",
      name: "list_clusters",
      arguments: '{"projectId":',
    };
    let requestCount = 0;
    const fetch: typeof globalThis.fetch = async () =>
      new Response(
        sse([
          { type: "response.created", response },
          ...(requestCount++ === 0
            ? [
                { type: "response.output_item.added", item },
                { type: "response.output_item.done", item },
              ]
            : []),
          { type: "response.completed", response },
        ])
      );
    const assistant = createAssistant({
      client: createAssistantClient({ surface: "docs", fetch }),
      prepareTurn: () => ({
        tools: [makeTool({ requiresApproval: true, execute })],
      }),
    });

    await assistant.sendMessage("List clusters");

    expect(execute).not.toHaveBeenCalled();
    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: "The tool input is not valid JSON.",
    });
  });

  it("reports a thrown value that is not an Error", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Sorry."),
      },
      prepareTurn: () => ({
        tools: [
          makeTool({
            execute: () => Promise.reject("quota exceeded"),
          }),
        ],
      }),
    });

    await assistant.sendMessage("List clusters");

    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: "quota exceeded",
    });
  });

  it.each([undefined, { code: 26 }])(
    "sends an MCP tool's error result to the model (structured: %j)",
    async (structuredContent) => {
      const connection: McpConnection = {
        listTools: async () => [
          {
            name: "find",
            inputSchema: { type: "object" },
            annotations: { readOnlyHint: true },
          },
        ],
        callTool: async () => ({
          isError: true,
          content: [{ type: "text", text: "Collection not found" }],
          structuredContent,
        }),
      };
      const { assistant, server } = makeTestAssistant({
        server: {
          respond: ({ index }) =>
            index === 0 ? callTool("find") : answer("It does not exist."),
        },
        prepareTurn: () => ({
          mcpServers: [
            {
              type: "client",
              name: "mongodb",
              connection,
            },
          ],
        }),
      });

      await assistant.sendMessage("Find movies");

      expect(
        getToolCalls(assistant.getSnapshot().messages[1])[0]
      ).toMatchObject({
        name: "find",
        status: "failed",
        error: "Collection not found",
      });
      expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
        output: '[{"type":"text","text":"Collection not found"}]',
      });
    }
  );

  it("sends a failed MCP call's structured details when it has no content", async () => {
    const connection: McpConnection = {
      listTools: async () => [
        {
          name: "find",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ],
      callTool: async () => ({
        isError: true,
        content: [],
        structuredContent: { code: 26 },
      }),
    };
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("find") : answer("It does not exist."),
      },
      prepareTurn: () => ({
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection,
          },
        ],
      }),
    });

    await assistant.sendMessage("Find movies");

    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: '{"code":26}',
    });
  });

  it("stops work when disposed", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: () => [
          { type: "text", text: "Slow" },
          { type: "delay", ms: 1000 },
        ],
      },
    });

    const sent = assistant.sendMessage("One");
    await assistant.dispose();
    await sent;

    expect(assistant.getSnapshot().messages[1].status).toBe("stopped");
    await expect(assistant.sendMessage("Two")).rejects.toThrow(
      "This assistant was disposed."
    );
  });
});

describe("message confirmation", () => {
  const CONFIRMATION = "Explain plan metadata may be used.";

  function makeConfirmingAssistant() {
    const prepareTurn = vi.fn(() => ({}));
    return {
      prepareTurn,
      ...makeTestAssistant({
        server: { respond: () => answer("Here is the plan.") },
        prepareTurn,
      }),
    };
  }

  async function sendForConfirmation(
    assistant: ReturnType<typeof makeConfirmingAssistant>["assistant"]
  ) {
    const sent = assistant.sendMessage({
      text: "Interpret this explain plan",
      confirmation: { message: CONFIRMATION },
    });
    const { messages } = await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });
    return { sent, messageId: messages[0].id };
  }

  it("sends the message once it is approved", async () => {
    const { assistant, server, prepareTurn } = makeConfirmingAssistant();

    const { sent, messageId } = await sendForConfirmation(assistant);
    expect(prepareTurn).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(0);
    assistant.respondToApproval(messageId, { type: "approve" });
    await sent;

    expect(server.responseBodies()).toHaveLength(1);
    expect(assistant.getSnapshot().messages).toEqual([
      expect.objectContaining({
        id: messageId,
        confirmation: { message: CONFIRMATION, status: "approved" },
      }),
      expect.objectContaining({ role: "assistant", status: "complete" }),
    ]);
  });

  it("sends nothing when it is rejected", async () => {
    const { assistant, server, prepareTurn } = makeConfirmingAssistant();

    const { sent, messageId } = await sendForConfirmation(assistant);
    assistant.respondToApproval(messageId, { type: "reject" });
    await sent;

    expect(prepareTurn).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(0);
    expect(assistant.getSnapshot()).toMatchObject({
      status: "idle",
      messages: [{ confirmation: { status: "rejected" } }],
    });
  });

  it("rejects a pending confirmation when a new message is sent", async () => {
    const { assistant, server } = makeConfirmingAssistant();

    const { sent } = await sendForConfirmation(assistant);
    await assistant.sendMessage("Something else");
    await sent;

    expect(server.responseBodies()).toHaveLength(1);
    expect(
      assistant
        .getSnapshot()
        .messages.map(({ role, confirmation }) => [role, confirmation?.status])
    ).toEqual([
      ["user", "rejected"],
      ["user", undefined],
      ["assistant", undefined],
    ]);
  });

  it("rejects a pending confirmation when the user stops", async () => {
    const { assistant, server } = makeConfirmingAssistant();

    const { sent } = await sendForConfirmation(assistant);
    assistant.stop();

    expect(await sent).toBe("stopped");
    expect(server.requests).toHaveLength(0);
    expect(assistant.getSnapshot()).toMatchObject({
      status: "idle",
      messages: [{ confirmation: { status: "rejected" } }],
    });
  });

  it("rejects a pending confirmation when it times out", async () => {
    vi.useFakeTimers();
    try {
      const { assistant, server } = makeConfirmingAssistant();

      const { sent } = await sendForConfirmation(assistant);
      await vi.advanceTimersByTimeAsync(CONFIRMATION_TIMEOUT_MS);
      await sent;

      expect(server.requests).toHaveLength(0);
      expect(assistant.getSnapshot()).toMatchObject({
        status: "idle",
        messages: [{ confirmation: { status: "rejected" } }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask again on retry", async () => {
    const { assistant, server } = makeConfirmingAssistant();

    const { sent, messageId } = await sendForConfirmation(assistant);
    assistant.respondToApproval(messageId, { type: "approve" });
    await sent;
    await assistant.retry();

    expect(server.responseBodies()).toHaveLength(2);
    expect(assistant.getSnapshot().status).toBe("idle");
  });

  it("does not ask again on a retry while the approved message prepares", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Here is the plan.") },
      prepareTurn: ({ isRetry }) =>
        isRetry ? {} : new Promise<never>(() => undefined),
    });

    const { messageId } = await sendForConfirmation(assistant);
    assistant.respondToApproval(messageId, { type: "approve" });
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "submitted",
    });

    expect(await assistant.retry()).toBe("complete");
    expect(server.responseBodies()).toHaveLength(1);
    expect(assistant.getSnapshot().messages).toEqual([
      expect.objectContaining({ role: "user", confirmation: undefined }),
      expect.objectContaining({ role: "assistant", status: "complete" }),
    ]);
  });
});

describe("MCP tool calls", () => {
  it("fail a call whose input is not an object without running or asking", async () => {
    const mcpCallTool = vi.fn(async () => ({}));
    const connection: McpConnection = {
      listTools: async () => [
        {
          name: "drop",
          inputSchema: {},
          annotations: { destructiveHint: true },
        },
      ],
      callTool: mcpCallTool,
    };
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("drop", ["movies"]) : answer("It failed."),
      },
      prepareTurn: () => ({
        mcpServers: [{ type: "client", name: "mongodb", connection }],
      }),
    });

    expect(await assistant.sendMessage("Drop movies")).toBe("complete");
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: "The tool input must be a JSON object.",
    });
  });

  it("pass the call ID and the message's metadata to the connection", async () => {
    type Meta = { connectionId: string };
    const callOptions: unknown[] = [];
    const connection: McpConnection<Meta> = {
      listTools: async () => [
        { name: "find", inputSchema: {}, annotations: { readOnlyHint: true } },
      ],
      callTool: async (_call, { toolCallId, messageMetadata }) => {
        callOptions.push({ toolCallId, messageMetadata });
        return { structuredContent: [] };
      },
    };
    const server = createFakeAssistantServer({
      respond: ({ index }) =>
        index === 0 ? callTool("find") : answer("No documents."),
    });
    const assistant = createAssistant({
      client: createAssistantClient<Meta>({
        surface: "compass",
        fetch: server.fetch,
      }),
      prepareTurn: () => ({
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection,
          },
        ],
        metadata: { connectionId: "conn_1" },
      }),
    });

    await assistant.sendMessage("Find movies");

    expect(callOptions).toEqual([
      {
        toolCallId: getToolCalls(assistant.getSnapshot().messages[1])[0].id,
        messageMetadata: { connectionId: "conn_1" },
      },
    ]);
  });
});

/** A tool whose result the test releases, ignoring the abort signal like a host call that cannot be cancelled. */
function makeReleasableTool() {
  let release: (output: unknown) => void = () => undefined;
  const tool = makeTool({
    execute: () => new Promise((resolve) => (release = resolve)),
  });
  return { tool, release: (output: unknown) => release(output) };
}

const slowAnswer = (text: string): FakeStep[] => [
  { type: "text", text },
  { type: "delay", ms: 1000 },
];

describe("send outcomes", () => {
  it("resolves with how each send ended", async () => {
    let shouldPrepare = true;
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 1 ? { status: 503, body: { error: "Down" } } : answer("Ok"),
      },
      prepareTurn: () => shouldPrepare && {},
    });

    expect(await assistant.sendMessage("One")).toBe("complete");
    expect(await assistant.sendMessage("Two")).toBe("failed");
    expect(await assistant.retry()).toBe("complete");
    shouldPrepare = false;
    expect(await assistant.sendMessage("Three")).toBe("cancelled");
  });

  it("resolves a stopped send with stopped and a replaced one with superseded", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) => (index < 2 ? slowAnswer("Slow") : answer("Ok")),
      },
    });
    const streaming = () =>
      waitForSnapshot({
        assistant,
        predicate: ({ status }) => status === "streaming",
      });

    const stopped = assistant.sendMessage("One");
    await streaming();
    assistant.stop();
    const replaced = assistant.sendMessage("Two");
    await streaming();
    const replacing = assistant.sendMessage("Three");

    expect(await stopped).toBe("stopped");
    expect(await replaced).toBe("superseded");
    expect(await replacing).toBe("complete");
  });

  it("stops a turn when a host event callback stops it as the turn starts", async () => {
    let stop: () => void = () => undefined;
    const { assistant } = makeTestAssistant({
      server: { respond: () => slowAnswer("Slow") },
      clientOptions: {
        onEvent: (event) => {
          if (event.name === "Assistant Prompt Submitted") stop();
        },
      },
    });
    stop = () => assistant.stop();

    expect(await assistant.sendMessage("One")).toBe("stopped");
  });

  it("finishes a turn before a host event callback replaces it", async () => {
    let replace: () => Promise<SendOutcome> = () =>
      Promise.resolve("cancelled");
    let replacing: Promise<SendOutcome> | undefined;
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? slowAnswer("Slow") : answer("Ok"),
      },
      clientOptions: {
        onEvent: (event) => {
          if (event.name === "Assistant Prompt Submitted")
            replacing ??= replace();
        },
      },
    });
    replace = () => assistant.sendMessage("Two");

    expect(await assistant.sendMessage("One")).toBe("superseded");
    expect(await replacing).toBe("complete");
    expect(
      assistant.getSnapshot().messages.map(({ role, status }) => [role, status])
    ).toEqual([
      ["user", "complete"],
      ["assistant", "stopped"],
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
  });

  it("fails a send whose fetch aborts without a stop", async () => {
    const events: AssistantEvent[] = [];
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      clientOptions: {
        fetch: async () => {
          throw new DOMException("Timed out", "AbortError");
        },
        onEvent: (event) => events.push(event),
      },
    });

    expect(await assistant.sendMessage("One")).toBe("failed");
    expect(assistant.getSnapshot().error).toMatchObject({
      code: "network",
      retryable: true,
    });
    expect(events.at(-1)).toMatchObject({
      name: "Assistant Response Failed",
      error_code: "network",
      retryable: true,
    });
  });

  it.each([-1, 1.5, Number.NaN])("rejects maxToolSteps %s", (maxToolSteps) => {
    expect(() =>
      makeTestAssistant({ server: { respond: () => [] }, maxToolSteps })
    ).toThrow("maxToolSteps");
  });

  it("does not retry when there is nothing to resend", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });

    expect(await assistant.retry()).toBe("cancelled");
    expect(server.requests).toHaveLength(0);
  });
});

describe("overlapping sends", () => {
  const failFirst = ({ index }: { index: number }) =>
    index === 0
      ? { status: 503, body: { error: "Down" } }
      : answer(`Answer ${index}`);

  it("keeps a message sent right after a retry", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: failFirst },
    });
    await assistant.sendMessage("One");

    const retried = assistant.retry();
    const sent = assistant.sendMessage("Two");

    expect(await retried).toBe("superseded");
    expect(await sent).toBe("complete");
    expect(
      assistant
        .getSnapshot()
        .messages.map((message) => [message.role, getMessageText(message)])
    ).toEqual([
      ["user", "One"],
      ["assistant", ""],
      ["user", "Two"],
      ["assistant", "Answer 1"],
    ]);
    expect(server.responseBodies().at(-1)?.input).toEqual([
      { role: "user", content: "Two" },
    ]);
  });

  it("retries the message that was sent just before the retry", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: failFirst },
    });
    await assistant.sendMessage("One");

    const sent = assistant.sendMessage("Two");
    const retried = assistant.retry();

    expect(await sent).toBe("superseded");
    expect(await retried).toBe("complete");
    expect(server.responseBodies().at(-1)?.input).toEqual([
      { role: "user", content: "Two" },
    ]);
    expect(
      assistant.getSnapshot().messages.map(({ role, status }) => [role, status])
    ).toEqual([
      ["user", "complete"],
      ["assistant", "failed"],
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
  });

  it("retries a message that is still preparing instead of the one before it", async () => {
    let preparations = 0;
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () =>
        ++preparations === 2 ? new Promise<never>(() => undefined) : {},
    });
    await assistant.sendMessage("One");

    const sent = assistant.sendMessage("Two");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "submitted",
    });
    const retried = assistant.retry();

    expect(await sent).toBe("superseded");
    expect(await retried).toBe("complete");
    expect(
      assistant.getSnapshot().messages.map((message) => getMessageText(message))
    ).toEqual(["One", "Ok", "Two", "Ok"]);
  });

  it("replaces the retried turn when a preparing retry is retried", async () => {
    const retryFlags: boolean[] = [];
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: ({ isRetry }) => {
        retryFlags.push(isRetry);
        return retryFlags.length === 2
          ? new Promise<never>(() => undefined)
          : {};
      },
    });
    await assistant.sendMessage("One");

    const firstRetry = assistant.retry();
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "submitted",
    });
    const secondRetry = assistant.retry();

    expect(await firstRetry).toBe("superseded");
    expect(await secondRetry).toBe("complete");
    expect(retryFlags).toEqual([false, true, true]);
    expect(
      assistant.getSnapshot().messages.map((message) => getMessageText(message))
    ).toEqual(["One", "Ok"]);
  });

  it.each([
    ["newConversation", "superseded", 0],
    ["stop", "stopped", 2],
  ] as const)(
    "does not start a waiting send after %s",
    async (method, outcome, messageCount) => {
      const { assistant, server } = makeTestAssistant({
        server: { respond: () => slowAnswer("Slow") },
      });
      const first = assistant.sendMessage("One");
      await waitForSnapshot({
        assistant,
        predicate: ({ status }) => status === "streaming",
      });

      const waiting = assistant.sendMessage("Two");
      assistant[method]();

      expect(await waiting).toBe(outcome);
      await first;
      expect(assistant.getSnapshot().messages).toHaveLength(messageCount);
      expect(server.responseBodies()).toHaveLength(1);
    }
  );
});

describe("stored conversations after failures", () => {
  it("still owes the outputs a failed request carried, and not the calls its response made", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) => {
          if (index === 0) return callTool("list_clusters");
          if (index === 1) {
            return [
              ...callTool("list_projects"),
              { type: "error", code: "server_error", message: "Model failed" },
            ];
          }
          return answer("Ok");
        },
      },
      privacy: { store: true },
      prepareTurn: () => ({ tools: [makeTool()] }),
    });

    await assistant.sendMessage("List clusters");
    expect(assistant.getSnapshot().error).toMatchObject({ code: "server" });
    await assistant.sendMessage("Again");

    expect(server.responseBodies()[2].input).toEqual([
      {
        type: "function_call_output",
        call_id: "call_list_clusters",
        output: '[{"name":"Cluster0"}]',
      },
      { role: "user", content: "Again" },
    ]);
  });

  it("resends context on retry when a failed turn's first request was kept", async () => {
    let context = "Page: /clusters";
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) => {
          if (index === 1) return callTool("list_clusters");
          if (index === 2) return { status: 503, body: { error: "Down" } };
          return answer("Ok");
        },
      },
      privacy: { store: true },
      prepareTurn: () => ({ context, tools: [makeTool()] }),
    });
    await assistant.sendMessage("One");
    context = "Page: /data";
    await assistant.sendMessage("Two");
    context = "Page: /clusters";

    await assistant.retry();

    expect(server.responseBodies()[3].input).toEqual(
      expect.arrayContaining([
        { role: "developer", content: "Page: /clusters" },
        { role: "user", content: "Two" },
      ])
    );
  });
});

describe("turns without history", () => {
  it("sends a turn without history unstored, outside the stored conversation", async () => {
    const { assistant, server } = makeTestAssistant({
      server: { respond: ({ index }) => answer(`Answer ${index}`) },
      privacy: { store: true },
    });

    await assistant.sendMessage("One");
    await assistant.sendMessage({ text: "Aside", includeHistory: false });
    await assistant.sendMessage("Two");

    const [, aside, second] = server.responseBodies();
    expect(aside).toMatchObject({ store: false });
    expect(aside.previous_response_id).toBeUndefined();
    expect(second).toMatchObject({
      store: true,
      previous_response_id: "resp_0",
    });
    expect(assistant.getSnapshot().conversationFull).toBe(false);
  });
});

describe("turn telemetry", () => {
  const TERMINAL_EVENTS = new Set([
    "Assistant Response Generated",
    "Assistant Response Failed",
    "Assistant Response Stopped",
  ]);

  it("carries no prompt, context, response or feedback text", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Secret answer text") },
      prepareTurn: () => ({ context: "Secret context text" }),
    });
    await assistant.sendMessage({
      text: "Secret prompt text",
      displayText: "Secret display text",
    });
    const reply = assistant.getSnapshot().messages[1];
    await assistant.submitFeedback(reply.id, {
      rating: false,
      comment: "Secret comment text",
    });

    const serialized = JSON.stringify(events);
    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Generated",
      "Assistant Feedback Submitted",
    ]);
    for (const text of [
      "Secret prompt text",
      "Secret display text",
      "Secret context text",
      "Secret answer text",
      "Secret comment text",
    ]) {
      expect(serialized).not.toContain(text);
    }
  });

  it("reports the time to the first token within the latency", async () => {
    const DELAY_MS = 20;
    const TIMER_SLACK_MS = 5;
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: () => [
          { type: "delay", ms: DELAY_MS },
          { type: "text", text: "Hello!" },
          { type: "delay", ms: DELAY_MS },
        ],
      },
    });

    await assistant.sendMessage("Hi");

    const generated = events.find(
      ({ name }) => name === "Assistant Response Generated"
    );
    expect(generated).toMatchObject({
      time_to_first_token_ms: expect.any(Number),
      latency_ms: expect.any(Number),
    });
    if (generated?.name !== "Assistant Response Generated") return;
    expect(generated.time_to_first_token_ms).toBeGreaterThanOrEqual(
      DELAY_MS - TIMER_SLACK_MS
    );
    expect(generated.latency_ms).toBeGreaterThanOrEqual(
      generated.time_to_first_token_ms + DELAY_MS - TIMER_SLACK_MS
    );
  });

  it("ends each prompt with one terminal event when a send replaces it", async () => {
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? [
                { type: "text", text: "Slow" },
                { type: "delay", ms: 1000 },
              ]
            : answer("Fast"),
      },
    });

    const first = assistant.sendMessage("One");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });
    await assistant.sendMessage("Two");
    await first;
    await assistant.retry();

    const names = eventNames(events);
    expect(
      names.filter((name) => name === "Assistant Prompt Submitted")
    ).toHaveLength(3);
    expect(names.filter((name) => TERMINAL_EVENTS.has(name))).toEqual([
      "Assistant Response Stopped",
      "Assistant Response Generated",
      "Assistant Response Generated",
    ]);
  });

  it("reports a turn that newConversation cancels as stopped", async () => {
    const { assistant, events } = makeTestAssistant({
      server: {
        respond: () => [
          { type: "text", text: "Slow" },
          { type: "delay", ms: 1000 },
        ],
      },
    });

    const sent = assistant.sendMessage("One");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });
    assistant.newConversation();
    await sent;

    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant New Chat Started",
      "Assistant Response Stopped",
    ]);
    expect(events[1]).toMatchObject({ message_count: 2 });
  });

  it("reports the prompt with the request ID it sends", async () => {
    const { assistant, events, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });

    await assistant.sendMessage("Hi");

    const requestId = server.requests[0].headers.get(CLIENT_REQUEST_ID_HEADER);
    expect(requestId).toMatch(REQUEST_ID_RE);
    expect(events[0]).toMatchObject({
      name: "Assistant Prompt Submitted",
      request_id: requestId,
    });
  });

  it("sends nothing when the prompt event's handler stops the turn", async () => {
    const fetch = vi.fn(async () => new Response(null));
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      clientOptions: {
        fetch,
        onEvent: (event) => {
          events.push(event);
          if (event.name === "Assistant Prompt Submitted") assistant.stop();
        },
      },
    });

    expect(await assistant.sendMessage("Hi")).toBe("stopped");
    expect(fetch).not.toHaveBeenCalled();
    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Stopped",
    ]);
  });

  it("sends a turn where AbortSignal lacks throwIfAborted", async () => {
    const original = Object.getOwnPropertyDescriptor(
      AbortSignal.prototype,
      "throwIfAborted"
    );
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", {
      value: undefined,
      configurable: true,
    });
    try {
      const { assistant } = makeTestAssistant({
        server: { respond: () => answer("Ok") },
      });

      expect(await assistant.sendMessage("Hi")).toBe("complete");
    } finally {
      if (original) {
        Object.defineProperty(
          AbortSignal.prototype,
          "throwIfAborted",
          original
        );
      }
    }
  });

  it("finishes a stopped turn before reporting it", async () => {
    let status: string | undefined;
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => slowAnswer("Slow") },
      clientOptions: {
        onEvent: (event) => {
          events.push(event);
          if (event.name !== "Assistant Response Stopped") return;
          status = assistant.getSnapshot().messages.at(-1)?.status;
        },
      },
    });
    const sent = assistant.sendMessage("Hi");
    await waitForSnapshot({
      assistant,
      predicate: ({ messages }) => Boolean(messages[1]?.responseId),
    });

    assistant.stop();
    await sent;

    expect(status).toBe("stopped");
    expect(events.at(-1)).toMatchObject({
      name: "Assistant Response Stopped",
      response_id: "resp_0",
    });
  });

  it.each([
    [
      "a failed request",
      {
        server: {
          respond: () => ({ status: 503, body: { error: "Down" } }),
        },
      },
    ],
    [
      "a failed prepareTurn",
      {
        server: { respond: () => answer("Ok") },
        prepareTurn: () => {
          throw new Error("No connection");
        },
      },
    ],
  ])("finishes the turn for %s before reporting it", async (_, options) => {
    let error: unknown;
    const { assistant } = makeTestAssistant({
      ...options,
      clientOptions: {
        onEvent: ({ name }) => {
          if (name === "Assistant Response Failed") {
            error = assistant.getSnapshot().error;
          }
        },
      },
    });

    expect(await assistant.sendMessage("Hi")).toBe("failed");
    expect(error).toBeDefined();
    expect(error).toBe(assistant.getSnapshot().error);
  });

  it("records feedback on the message before reporting it", async () => {
    let recorded: unknown;
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      clientOptions: {
        onEvent: ({ name }) => {
          if (name !== "Assistant Feedback Submitted") return;
          recorded = assistant.getSnapshot().messages[1].feedback;
        },
      },
    });
    await assistant.sendMessage("Hi");

    await assistant.submitFeedback(assistant.getSnapshot().messages[1].id, {
      rating: true,
    });

    expect(recorded).toEqual({ rating: true, hasComment: false });
  });

  it("records the feedback it sent when the caller changes it mid-request", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("Hi");
    const feedback: Feedback = { rating: true, comment: "Nice" };

    const submitted = assistant.submitFeedback(
      assistant.getSnapshot().messages[1].id,
      feedback
    );
    feedback.rating = false;
    feedback.comment = undefined;
    await submitted;

    expect(assistant.getSnapshot().messages[1].feedback).toEqual({
      rating: true,
      hasComment: true,
    });
  });

  it("tracks UI events on an answer that is still streaming", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => slowAnswer("Slow") },
    });
    const sent = assistant.sendMessage("Hi");
    const { messages } = await waitForSnapshot({
      assistant,
      predicate: ({ messages }) => Boolean(messages[1]?.responseId),
    });

    assistant.track(
      { name: "Assistant Item Copied", item_copied: "message" },
      { messageId: messages[1].id }
    );
    assistant.stop();
    await sent;

    expect(
      events.find(({ name }) => name === "Assistant Item Copied")
    ).toMatchObject({ response_id: "resp_0" });
  });
});

describe("after dispose", () => {
  it("rejects feedback and skill requests and ignores tracked events", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    await assistant.sendMessage("Hi");
    const reply = assistant.getSnapshot().messages[1];
    await assistant.dispose();
    const eventCount = events.length;

    await expect(
      assistant.submitFeedback(reply.id, { rating: true })
    ).rejects.toThrow("This assistant was disposed.");
    await expect(assistant.listSkills()).rejects.toThrow(
      "This assistant was disposed."
    );
    assistant.track({ name: "Assistant Closed" });
    expect(events).toHaveLength(eventCount);
  });
});

describe("tool calls that outlive their turn", () => {
  it("gives the model and the transcript a result that arrives after a stop", async () => {
    const { tool, release } = makeReleasableTool();
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Next"),
      },
      prepareTurn: () => ({ tools: [tool] }),
    });
    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });
    assistant.stop();
    await sent;

    release(["Cluster0"]);
    const { messages } = await waitForSnapshot({
      assistant,
      predicate: (snapshot) =>
        getToolCalls(snapshot.messages[1])[0]?.status === "succeeded",
    });
    await assistant.sendMessage("Next");

    expect(getToolCalls(messages[1])[0]).toMatchObject({
      status: "succeeded",
      output: ["Cluster0"],
    });
    expect(server.responseBodies()[1].input).toEqual(
      expect.arrayContaining([
        {
          type: "function_call_output",
          call_id: "call_list_clusters",
          output: '["Cluster0"]',
        },
      ])
    );
  });

  it("keeps a call cancelled when its result arrives after the model was told", async () => {
    const { tool, release } = makeReleasableTool();
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Next"),
      },
      prepareTurn: () => ({ tools: [tool] }),
    });
    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });
    assistant.stop();
    await sent;
    await assistant.sendMessage("Next");

    release(["Cluster0"]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getToolCalls(assistant.getSnapshot().messages[1])[0].status).toBe(
      "cancelled"
    );
  });

  it("reports running calls as cancelled when a new conversation replaces the turn", async () => {
    const { assistant, events } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({
        tools: [makeTool({ execute: () => new Promise(() => undefined) })],
      }),
    });
    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });

    assistant.newConversation();
    await sent;

    expect(events).toContainEqual(
      expect.objectContaining({
        name: "Assistant Tool Call Finished",
        tool_name: "list_clusters",
        status: "cancelled",
      })
    );
  });

  it("tells the model why calls past the step limit did not run", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index < 2 ? callTool("list_clusters") : answer("Ok"),
      },
      prepareTurn: () => ({ tools: [makeTool()] }),
      maxToolSteps: 1,
    });

    await assistant.sendMessage("Loop");
    await assistant.sendMessage("Next");

    expect(server.responseBodies()[2].input).toEqual(
      expect.arrayContaining([
        {
          type: "function_call_output",
          call_id: "call_list_clusters",
          output:
            '{"error":"This tool did not run: the response reached its limit of tool calls."}',
        },
      ])
    );
  });

  it("stops a turn while an MCP server is still listing its tools", async () => {
    let listsTools = true;
    const connection: McpConnection = {
      listTools: () => new Promise(() => undefined),
      callTool: async () => ({}),
    };
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () =>
        listsTools
          ? { mcpServers: [{ type: "client", name: "slow", connection }] }
          : {},
    });

    const sent = assistant.sendMessage("Hi");
    await waitForSnapshot({
      assistant,
      predicate: ({ messages }) => messages.length === 2,
    });
    assistant.stop();

    expect(await sent).toBe("stopped");
    listsTools = false;
    expect(await assistant.sendMessage("Again")).toBe("complete");
  });
});

describe("tool round trips", () => {
  it("starts no more calls once a finished call's handler stops the turn", async () => {
    const executed: string[] = [];
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0
            ? [...callTool("first"), ...callTool("second")]
            : answer("Ok"),
      },
      prepareTurn: () => ({
        tools: ["first", "second"].map((name) =>
          makeTool({
            name,
            execute: () => {
              executed.push(name);
              throw new Error("Failed");
            },
          })
        ),
      }),
      clientOptions: {
        onEvent: ({ name }) => {
          if (name === "Assistant Tool Call Finished") assistant.stop();
        },
      },
    });

    expect(await assistant.sendMessage("Run both")).toBe("stopped");
    expect(executed).toEqual(["first"]);
  });

  it("retries a continuation whose previous response is not stored yet", async () => {
    let isStored = false;
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) => {
          if (index === 0) return callTool("list_clusters");
          if (!isStored) {
            isStored = true;
            return MESSAGE_NOT_FOUND_RESPONSE;
          }
          return answer("Done");
        },
      },
      privacy: { store: true },
      prepareTurn: () => ({ tools: [makeTool()] }),
    });

    expect(await assistant.sendMessage("List clusters")).toBe("complete");
    const [, missed, retried] = server.responseBodies();
    expect(retried).toEqual(missed);
    expect(retried).toMatchObject({ previous_response_id: "resp_0" });
  });

  it("does not retry a missing response that starts a turn", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? answer("Ok") : MESSAGE_NOT_FOUND_RESPONSE,
      },
      privacy: { store: true },
    });
    await assistant.sendMessage("One");

    expect(await assistant.sendMessage("Two")).toBe("failed");
    expect(server.responseBodies()).toHaveLength(2);
  });

  it("keeps a late result from a tool with a data policy from the model", async () => {
    const { tool, release } = makeReleasableTool();
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Next"),
      },
      prepareTurn: () => ({
        tools: [{ ...tool, dataPolicy: { storeOutput: "omit" } }],
      }),
    });
    const sent = assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });
    assistant.stop();
    await sent;

    release(["Cluster0"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await assistant.sendMessage("Next");

    expect(getToolCalls(assistant.getSnapshot().messages[1])[0].status).toBe(
      "cancelled"
    );
    expect(server.responseBodies()[1].input).toContainEqual({
      type: "function_call_output",
      call_id: "call_list_clusters",
      output:
        '{"error":"The user stopped the response before this tool finished."}',
    });
  });

  it("keeps an undelivered result from a tool with a data policy out of later turns", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) => {
          if (index === 0) return callTool("list_clusters");
          if (index === 1) return { status: 503, body: { error: "Down" } };
          return answer("Ok");
        },
      },
      prepareTurn: () => ({
        tools: [makeTool({ dataPolicy: { storeOutput: "omit" } })],
      }),
    });

    expect(await assistant.sendMessage("List clusters")).toBe("failed");
    const exported = JSON.parse(JSON.stringify(assistant.exportState()));
    await assistant.sendMessage("Next");

    expect(JSON.stringify(exported.resume.ledger)).not.toContain("Cluster0");
    expect(JSON.stringify(server.responseBodies()[2])).not.toContain(
      "Cluster0"
    );
  });

  it("withholds a delivered result from a tool with a data policy from later turns", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok"),
      },
      prepareTurn: () => ({
        tools: [makeTool({ dataPolicy: { traceOutput: "omit" } })],
      }),
    });

    await assistant.sendMessage("List clusters");
    await assistant.sendMessage("Next");

    const [, delivered, later] = server.responseBodies();
    expect(JSON.stringify(delivered)).toContain("Cluster0");
    expect(JSON.stringify(later)).not.toContain("Cluster0");
  });

  it("withholds a rejection reason for a tool with a data policy from later turns", async () => {
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok"),
      },
      prepareTurn: () => ({
        tools: [
          makeTool({
            requiresApproval: true,
            dataPolicy: { traceOutput: "omit" },
          }),
        ],
      }),
    });

    const sent = assistant.sendMessage("List clusters");
    const { pendingApprovals } = await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });
    assistant.respondToApproval(pendingApprovals[0].id, {
      type: "reject",
      reason: "Not cluster ABC123",
    });
    await sent;
    await assistant.sendMessage("Next");

    const [, delivered, later] = server.responseBodies();
    expect(JSON.stringify(delivered)).toContain("ABC123");
    expect(JSON.stringify(later)).not.toContain("ABC123");
  });

  it("exports a rejection made while a stored round is still streaming", async () => {
    const options = {
      server: {
        respond: ({ index }: { index: number }): FakeStep[] =>
          index === 0
            ? [...callTool("list_clusters"), { type: "delay", ms: 1000 }]
            : answer("Ok"),
      },
      privacy: { store: true },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
    };
    const { assistant } = makeTestAssistant(options);
    void assistant.sendMessage("List clusters");
    const { pendingApprovals } = await waitForSnapshot({
      assistant,
      predicate: ({ pendingApprovals }) => pendingApprovals.length > 0,
    });
    assistant.respondToApproval(pendingApprovals[0].id, {
      type: "reject",
      reason: "Do not retry",
    });

    const exported = JSON.parse(JSON.stringify(assistant.exportState()));
    await assistant.dispose();

    const restored = makeTestAssistant({
      ...options,
      server: { respond: () => answer("Ok") },
      initialState: exported,
    });
    await restored.assistant.sendMessage("Next");
    expect(JSON.stringify(restored.server.responseBodies()[0].input)).toContain(
      "Do not retry"
    );
  });

  it("settles an approval before its event, so a send from the event interrupts nothing", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 0 ? callTool("list_clusters") : answer("Ok"),
      },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
      clientOptions: {
        onEvent: ({ name }) => {
          if (name === "Assistant Tool Approval Decided") {
            void assistant.sendMessage("Something else");
          }
        },
      },
    });

    void assistant.sendMessage("List clusters");
    const { pendingApprovals } = await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });
    assistant.respondToApproval(pendingApprovals[0].id, { type: "approve" });
    await waitForSnapshot({
      assistant,
      predicate: ({ status, messages }) =>
        status === "idle" && messages.length === 4,
    });

    expect(
      getToolCalls(assistant.getSnapshot().messages[1])
    ).not.toContainEqual(expect.objectContaining({ status: "running" }));
  });

  it("exports the calls a stored round that is still streaming owes", async () => {
    const options = {
      server: {
        respond: ({ index }: { index: number }): FakeStep[] =>
          index === 0
            ? callTool("list_clusters")
            : index === 1
            ? [...callTool("get_cluster"), { type: "delay", ms: 1000 }]
            : answer("Ok"),
      },
      privacy: { store: true },
      prepareTurn: () => ({
        tools: [makeTool(), makeTool({ name: "get_cluster" })],
      }),
    };
    const { assistant } = makeTestAssistant(options);
    void assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ messages }) =>
        messages.length > 1 &&
        getToolCalls(messages[1]).some(({ id }) => id === "call_get_cluster"),
    });

    const exported = JSON.parse(JSON.stringify(assistant.exportState()));
    await assistant.dispose();

    const restored = makeTestAssistant({ ...options, initialState: exported });
    await restored.assistant.sendMessage("Next");
    expect(restored.server.responseBodies()[0]).toMatchObject({
      previous_response_id: "resp_1",
      input: [
        {
          type: "function_call_output",
          call_id: "call_get_cluster",
          output:
            '{"error":"The user stopped the response before this tool finished."}',
        },
        { role: "user", content: "Next" },
      ],
    });
  });
});

describe("exported state", () => {
  it("restores a message that waited for confirmation as not sent", async () => {
    const { assistant, client } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
    });
    void assistant.sendMessage({
      text: "Share",
      confirmation: { message: "Share query data?" },
    });
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });

    const restored = createAssistant({
      client,
      initialState: JSON.parse(JSON.stringify(assistant.exportState())),
    });

    expect(restored.getSnapshot()).toMatchObject({
      status: "idle",
      messages: [
        { confirmation: { message: "Share query data?", status: "rejected" } },
      ],
    });
    await assistant.dispose();
  });

  it("exports a call that waits for approval as cancelled", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
    });
    void assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "awaiting-approval",
    });

    const [, message] = assistant.exportState().messages;

    expect(getToolCalls(message)[0].status).toBe("cancelled");
    await assistant.dispose();
  });

  it("exports running calls as cancelled", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => callTool("list_clusters") },
      prepareTurn: () => ({
        tools: [makeTool({ execute: () => new Promise(() => undefined) })],
      }),
    });
    void assistant.sendMessage("List clusters");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "running-tools",
    });

    const [, message] = assistant.exportState().messages;

    expect(message.status).toBe("stopped");
    expect(getToolCalls(message)[0].status).toBe("cancelled");
    await assistant.dispose();
  });
});

describe("prepareTurn failures", () => {
  it("reports the prompt and the failure", async () => {
    const { assistant, events, server } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () => {
        throw new Error("No connection");
      },
    });

    expect(await assistant.sendMessage("Hi")).toBe("failed");

    expect(server.requests).toHaveLength(0);
    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Failed",
    ]);
    expect(events[1]).toMatchObject({ error_code: "bad-request" });
  });
});

describe("retries that do not start", () => {
  it("keeps the error when prepareTurn cancels the retry of a failed turn", async () => {
    let shouldPrepare = true;
    const { assistant } = makeTestAssistant({
      server: { respond: () => ({ status: 503, body: { error: "Down" } }) },
      prepareTurn: () => shouldPrepare && {},
    });
    await assistant.sendMessage("One");
    shouldPrepare = false;

    expect(await assistant.retry()).toBe("cancelled");

    expect(assistant.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "server" },
    });
  });

  it("keep the latest turn when prepareTurn cancels the retry", async () => {
    let shouldPrepare = true;
    const { assistant, server } = makeTestAssistant({
      server: {
        respond: ({ index }) =>
          index === 1 ? { status: 503, body: { error: "Down" } } : answer("Ok"),
      },
      prepareTurn: () => shouldPrepare && {},
    });
    await assistant.sendMessage("One");
    await assistant.sendMessage("Two");
    shouldPrepare = false;

    expect(await assistant.retry()).toBe("cancelled");
    shouldPrepare = true;
    await assistant.retry();

    expect(
      assistant.getSnapshot().messages.map(({ role, status }) => [role, status])
    ).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
    expect(server.responseBodies()[2].input).toEqual([
      { role: "user", content: "One" },
      { role: "assistant", content: "Ok" },
      { role: "user", content: "Two" },
    ]);
  });

  it("keep the latest turn when the retry is stopped while it prepares", async () => {
    let isPreparing = false;
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      prepareTurn: () => {
        if (!isPreparing) return {};
        return new Promise<never>(() => undefined);
      },
    });
    await assistant.sendMessage("One");
    isPreparing = true;

    const retried = assistant.retry();
    assistant.stop();

    expect(await retried).toBe("stopped");
    expect(assistant.getSnapshot().messages).toHaveLength(2);
  });
});

describe("stored conversation limits", () => {
  const restoredNearLimit = {
    version: 1,
    threadId: "thread_restored",
    messages: [],
    resume: {
      store: true,
      storedUserMessages: 49,
      ledger: { history: [], owed: [] },
    },
  } as const;

  it("marks a restored conversation full once the server keeps its 50th prompt", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => answer("Ok") },
      initialState: restoredNearLimit,
    });
    expect(assistant.getSnapshot().conversationFull).toBe(false);

    await assistant.sendMessage("Fiftieth");

    expect(assistant.getSnapshot().conversationFull).toBe(true);
  });

  it("counts a stored prompt the client stopped reading", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => slowAnswer("Slow") },
      initialState: restoredNearLimit,
    });
    const sent = assistant.sendMessage("Fiftieth");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });

    assistant.stop();
    await sent;

    expect(assistant.getSnapshot().conversationFull).toBe(true);
  });

  it("does not count a stored prompt the server rejected", async () => {
    const { assistant } = makeTestAssistant({
      server: { respond: () => ({ status: 503, body: { error: "Down" } }) },
      initialState: restoredNearLimit,
    });

    await assistant.sendMessage("Fiftieth");

    expect(assistant.getSnapshot().conversationFull).toBe(false);
  });
});

describe("exported state", () => {
  it("exports a streaming answer as stopped", async () => {
    const { assistant } = makeTestAssistant({
      server: {
        respond: () => [
          { type: "skill_call", skillName: "mongodb-query" },
          ...slowAnswer("Slow"),
        ],
      },
    });
    void assistant.sendMessage("Hi");
    await waitForSnapshot({
      assistant,
      predicate: ({ messages }) => (messages[1]?.parts.length ?? 0) > 1,
    });

    const [, message] = assistant.exportState().messages;

    expect(message.status).toBe("stopped");
    expect(message.parts).toContainEqual(
      expect.objectContaining({ type: "skill", status: "complete" })
    );
    await assistant.dispose();
  });

  it("continues from a stored response that was streaming when exported", async () => {
    const options = {
      server: {
        respond: ({ index }: { index: number }) =>
          index === 1 ? slowAnswer("Slow") : answer("Ok"),
      },
      privacy: { store: true },
      prepareTurn: () => ({ context: "Page: /data" }),
    };
    const { assistant } = makeTestAssistant(options);
    await assistant.sendMessage("One");
    void assistant.sendMessage("Two");
    await waitForSnapshot({
      assistant,
      predicate: ({ status }) => status === "streaming",
    });

    const exported = JSON.parse(JSON.stringify(assistant.exportState()));
    await assistant.dispose();

    expect(exported.resume).toMatchObject({
      previousResponseId: "resp_1",
      lastSentContext: "Page: /data",
      storedUserMessages: 2,
    });
    const restored = makeTestAssistant({ ...options, initialState: exported });
    await restored.assistant.sendMessage("Three");
    expect(restored.server.responseBodies()[0]).toMatchObject({
      previous_response_id: "resp_1",
      input: [{ role: "user", content: "Three" }],
    });
  });
});
