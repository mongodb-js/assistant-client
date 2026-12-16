import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_THREAD_ID_HEADER,
  type Surface,
} from "@mongodb-js/assistant-protocol";
import {
  CLIENT_INTERNALS_KEY,
  MAX_TRACKED_RESPONSES,
  createAssistantClient,
  type Feedback,
} from "./client.js";
import { AssistantError } from "./errors.js";
import type { AssistantEvent } from "./events.js";
import { createFakeAssistantServer, type FakeStep } from "./testing/index.js";
import { eventNames, makeTestClient } from "./testUtils.js";
import { SDK_VERSION } from "./version.js";

const MODEL = "mongodb-chat-latest";
const REQUEST_ID_RE = /^req_/;
const ANSWER: FakeStep[] = [{ type: "text", text: "Hello!" }];
const DEFAULT_RESPONSES_URL = "https://knowledge.mongodb.com/api/v1/responses";

/** Records what reaches `fetch`, including fields the fake server ignores. */
function spyOnFetch(fetch: typeof globalThis.fetch) {
  const calls: { url: string; credentials?: RequestCredentials }[] = [];
  const spy: typeof globalThis.fetch = (input, init) => {
    calls.push({ url: String(input), credentials: init?.credentials });
    return fetch(input, init);
  };
  return { spy, calls };
}

const USER_ITEM = { role: "user", content: "Hi" } as const;
const TOOL = {
  type: "function",
  name: "lookup",
  parameters: {},
  strict: false,
} as const;

describe("createAssistantClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps a request to the wire body and headers", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
      surface: "data-explorer",
      analytics: () => ({
        analyticsId: "a1",
        segmentUserId: "u1",
        segmentAnonymousId: "anon1",
        orgId: "o1",
        projectId: "p1",
      }),
      trafficType: "cicd.e2e",
      getHeaders: () => ({ "X-CSRF-Token": "csrf" }),
    });

    await client.streamResponse({
      model: MODEL,
      input: "Hi",
      instructions: "Be brief.",
      entrypoint: "query-insights-query-analysis",
      threadId: "thread_1",
      privacy: {
        sensitiveStorage: true,
        trace: "full",
        traceToolArguments: "omit",
      },
      skills: { enabled: ["mongodb-schema-design"] },
      searchContent: { data_sources: ["docs"] },
      reasoningEffort: "low",
      maxOutputTokens: 2000,
    }).completed;

    const [request] = server.requests;
    expect(Object.fromEntries(request.headers)).toMatchObject({
      "x-request-origin": "atlas-data-explorer",
      "x-assistant-entrypoint": "query-insights-query-analysis",
      "x-client-thread-id": "thread_1",
      "x-client-request-id": expect.stringMatching(REQUEST_ID_RE),
      "x-request-traffic-type": "cicd.e2e",
      "x-segment-user-id": "u1",
      "x-segment-anonymous-id": "anon1",
      "x-csrf-token": "csrf",
      "x-assistant-client": `@mongodb-js/assistant-sdk@${SDK_VERSION}`,
    });
    expect(request.body).toEqual({
      model: MODEL,
      input: "Hi",
      instructions: "Be brief.",
      store: false,
      stream: true,
      metadata: {
        sensitive_storage: "true",
        trace: "full",
        trace_tool_arguments: "omit",
        analytics_id: "a1",
        org_id: "o1",
        project_id: "p1",
        surface: "data-explorer",
      },
      skills: { clientEnabledSkills: ["mongodb-schema-design"] },
      internal_tools: { search_content: { data_sources: ["docs"] } },
      max_output_tokens: 2000,
      reasoning: { effort: "low" },
    });
  });

  it("defaults to minimal tracing and leaves other unset privacy fields to the server", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    const [body] = server.responseBodies();
    expect(body.store).toBe(false);
    expect(body.metadata).toEqual({ trace: "minimal", surface: "docs" });
  });

  it("sends an entrypoint the SDK does not know and surfaces the server's rejection", async () => {
    const UNKNOWN_ENTRYPOINT = "brand-new-entrypoint";
    const { client, server } = makeTestClient({
      server: {
        respond: () => ({
          status: 400,
          body: { error: `Invalid entrypoint: ${UNKNOWN_ENTRYPOINT}` },
        }),
      },
    });

    const stream = client.streamResponse({
      model: MODEL,
      input: "Find users",
      entrypoint: UNKNOWN_ENTRYPOINT,
    });

    await expect(stream.completed).rejects.toMatchObject({
      code: "bad-request",
      retryable: false,
      httpStatus: 400,
      message: `Invalid entrypoint: ${UNKNOWN_ENTRYPOINT}`,
    });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].headers.get("x-assistant-entrypoint")).toBe(
      UNKNOWN_ENTRYPOINT
    );
  });

  it("does not check privacy requirements before sending", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.streamResponse({
      model: MODEL,
      input: "Find users",
      entrypoint: "natural-language-to-mql",
      privacy: { store: true },
    }).completed;

    expect(server.requests).toHaveLength(1);
  });

  it.each<[string | undefined, boolean, RequestCredentials, string]>([
    [undefined, true, "include", DEFAULT_RESPONSES_URL],
    [undefined, false, "omit", DEFAULT_RESPONSES_URL],
    [
      "https://knowledge-qa.mongodb.com/api/v1/",
      true,
      "include",
      "https://knowledge-qa.mongodb.com/api/v1/responses",
    ],
    [
      "https://knowledge-qa.mongodb.com/api/v1///",
      false,
      "omit",
      "https://knowledge-qa.mongodb.com/api/v1/responses",
    ],
  ])(
    "sends to %s with store %s using %s credentials",
    async (baseUrl, store, credentials, url) => {
      const server = createFakeAssistantServer({ respond: () => ANSWER });
      const { spy, calls } = spyOnFetch(server.fetch);
      const client = createAssistantClient({
        baseUrl,
        surface: "docs",
        fetch: spy,
      });

      await client.streamResponse({
        model: MODEL,
        input: "Hi",
        privacy: { store },
      }).completed;

      expect(calls).toEqual([{ url, credentials }]);
    }
  );

  it("reads a baseUrl function on every request", async () => {
    let baseUrl = "https://knowledge-dev.mongodb.com/api/v1";
    const server = createFakeAssistantServer({ respond: () => ANSWER });
    const { spy, calls } = spyOnFetch(server.fetch);
    const client = createAssistantClient({
      baseUrl: () => baseUrl,
      surface: "docs",
      fetch: spy,
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;
    baseUrl = DEFAULT_RESPONSES_URL.replace("/responses", "");
    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    expect(calls.map(({ url }) => url)).toEqual([
      "https://knowledge-dev.mongodb.com/api/v1/responses",
      DEFAULT_RESPONSES_URL,
    ]);
  });

  it.each<[Surface, string | undefined, string]>([
    ["compass", undefined, "mongodb-compass"],
    ["cluster-builder", undefined, "atlas-cluster-builder"],
    [
      "docs",
      "https://www.mongodb.com/docs/atlas/",
      "https://www.mongodb.com/docs/atlas/",
    ],
    [
      "docs",
      "https://www.mongodb.com/docs/atlas/?q=reset+password#setup",
      "https://www.mongodb.com/docs/atlas/",
    ],
    [
      "docs",
      "https://user:secret@www.mongodb.com/docs/atlas/",
      "https://www.mongodb.com/docs/atlas/",
    ],
    [
      "atlas-home",
      "https://cloud.mongodb.com/v2/5f1a2b3c4d5e6f7a8b9c0d1e#/overview",
      "https://cloud.mongodb.com",
    ],
    ["docs", undefined, "docs"],
  ])(
    "sends the %s surface on %s as origin %s",
    async (surface, href, origin) => {
      if (href) vi.stubGlobal("location", { href });
      const { client, server } = makeTestClient({
        server: { respond: () => ANSWER },
        surface,
      });

      await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

      expect(server.requests[0].headers.get("X-Request-Origin")).toBe(origin);
    }
  );

  it.each([
    [401, "Unauthorized", "unauthorized", false],
    [403, "Forbidden", "forbidden", false],
    [404, "Not Found", "bad-request", false],
    [413, "Too large", "request-too-large", false],
    [429, "Slow down", "rate-limited", true],
    [503, "Unavailable", "server", true],
    [
      400,
      "Too many messages. You cannot send more than 50 messages in this conversation.",
      "conversation-limit",
      false,
    ],
    [400, "Bad input", "bad-request", false],
  ])("maps HTTP %i (%s) to %s", async (status, message, code, retryable) => {
    const { client } = makeTestClient({
      server: {
        respond: () => ({ status, body: { error: { message } } }),
      },
    });

    const stream = client.streamResponse({ model: MODEL, input: "Hi" });

    await expect(stream.completed).rejects.toMatchObject({
      code,
      retryable,
      httpStatus: status,
      message,
      requestId: stream.requestId,
    });
  });

  it("maps a Responses 404 to conversation-not-found", async () => {
    const { client } = makeTestClient({
      server: {
        respond: () => ({
          status: 404,
          body: {
            error: { code: "not_found_error", message: "Message not found" },
          },
        }),
      },
    });

    await expect(
      client.streamResponse({ model: MODEL, input: "Hi" }).completed
    ).rejects.toMatchObject({
      code: "conversation-not-found",
      httpStatus: 404,
    });
  });

  it.each<[FakeStep[], string, boolean]>([
    [[{ type: "error", message: "Model failed" }], "server", true],
    [
      [{ type: "error", code: "server_error", message: "Response timeout" }],
      "server",
      true,
    ],
    [
      [
        { type: "text", text: "Hel" },
        { type: "error", code: "invalid_request_error", message: "Too long" },
      ],
      "bad-request",
      false,
    ],
    [
      [{ type: "error", code: "rate_limit_error", message: "Slow down" }],
      "rate-limited",
      true,
    ],
    [
      [{ type: "error", code: "not_found_error", message: "No conversation" }],
      "conversation-not-found",
      false,
    ],
    [
      [
        {
          type: "error",
          code: "invalid_request_error",
          message: "Too many messages. You cannot send more than 50 messages.",
        },
      ],
      "conversation-limit",
      false,
    ],
    [[{ type: "error", code: "constructor", message: "Odd" }], "server", true],
    [
      [{ type: "text", text: "Hel" }, { type: "disconnect" }],
      "stream-interrupted",
      true,
    ],
  ])("rejects a broken stream %j as %s", async (steps, code, retryable) => {
    const { client } = makeTestClient({ server: { respond: () => steps } });

    const stream = client.streamResponse({ model: MODEL, input: "Hi" });

    await expect(stream.completed).rejects.toMatchObject({
      code,
      retryable,
      requestId: stream.requestId,
    });
  });

  it("rejects with aborted when the signal aborts with a custom reason", async () => {
    const { client, events } = makeTestClient({
      server: {
        respond: () => [
          { type: "text", text: "Hel" },
          { type: "delay", ms: 1000 },
        ],
      },
    });
    const controller = new AbortController();

    const stream = client.streamResponse(
      { model: MODEL, input: "Hi" },
      { signal: controller.signal }
    );
    controller.abort(new Error("Panel closed"));

    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
    await vi.waitFor(() =>
      expect(eventNames(events)).toEqual([
        "Assistant Prompt Submitted",
        "Assistant Response Stopped",
      ])
    );
  });

  it("reports a host fetch timeout as a failure, not a stop", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
      fetch: async () => {
        throw new DOMException("The operation timed out.", "AbortError");
      },
    });

    await expect(
      client.streamResponse({ model: MODEL, input: "Hi" }).completed
    ).rejects.toMatchObject({ code: "network", retryable: true });
    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({
        name: "Assistant Response Failed",
        error_code: "network",
        retryable: true,
      })
    );
  });

  it("rejects with aborted when the signal aborts before the request", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    const controller = new AbortController();
    controller.abort("closed");

    const stream = client.streamResponse(
      { model: MODEL, input: "Hi" },
      { signal: controller.signal }
    );

    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
    expect(server.requests).toHaveLength(0);
  });

  it("reports nothing and sends nothing for an invalid request", async () => {
    const { client, server, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    const stream = client.streamResponse({ model: MODEL, input: [] });

    await expect(stream.completed).rejects.toMatchObject({
      code: "bad-request",
      requestId: stream.requestId,
    });
    expect(server.requests).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("replays every event to each iterator", async () => {
    const { client } = makeTestClient({ server: { respond: () => ANSWER } });
    const stream = client.streamResponse({ model: MODEL, input: "Hi" });
    const collect = async () => {
      const types: string[] = [];
      for await (const event of stream) types.push(event.type);
      return types;
    };

    const [first, second] = await Promise.all([collect(), collect()]);

    expect(first).toEqual(second);
    expect(first.at(-1)).toBe("response.completed");
  });

  it("throws the stream's error from iteration", async () => {
    const { client } = makeTestClient({
      server: { respond: () => [{ type: "error", message: "Model failed" }] },
    });
    const stream = client.streamResponse({ model: MODEL, input: "Hi" });

    const iterate = async () => {
      for await (const _event of stream) {
        // Drains the stream.
      }
    };

    await expect(iterate()).rejects.toMatchObject({ code: "server" });
  });

  it("builds the completed response from annotations and calls", async () => {
    const { client } = makeTestClient({
      server: {
        respond: () => [
          { type: "skill_call", skillName: "mongodb-query" },
          { type: "text", text: "Use an index." },
          {
            type: "references",
            references: [{ url: "https://mongodb.com/docs/a", title: "A" }],
          },
          {
            type: "promotion",
            promotion: {
              type: "course",
              title: "Indexing",
              text: "Learn more",
              url: "https://learn.mongodb.com/indexing",
            },
          },
          {
            type: "verified_answer",
            id: "va_1",
            updatedAt: "2026-01-02T00:00:00.000Z",
          },
          {
            type: "function_call",
            name: "list_clusters",
            arguments: { projectId: "p1" },
            callId: "call_1",
          },
        ],
      },
    });

    const response = await client.streamResponse({ model: MODEL, input: "Hi" })
      .completed;

    expect(response).toEqual({
      id: "resp_0",
      text: "Use an index.",
      functionCalls: [
        {
          callId: "call_1",
          name: "list_clusters",
          arguments: '{"projectId":"p1"}',
        },
      ],
      sources: [{ url: "https://mongodb.com/docs/a", title: "A" }],
      promotions: [
        {
          id: "course:Indexing",
          type: "course",
          title: "Indexing",
          text: "Learn more",
          url: "https://learn.mongodb.com/indexing",
        },
      ],
      skillsUsed: ["mongodb-query"],
      verifiedAnswer: { id: "va_1", updatedAt: "2026-01-02T00:00:00.000Z" },
      usage: { inputTokens: 10, outputTokens: 20 },
    });
  });

  it("emits turn events with the shared context", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
      analytics: { orgId: "o1" },
    });

    const stream = client.streamResponse({
      model: MODEL,
      input: "Hi",
      threadId: "thread_1",
    });
    await stream.completed;

    expect(events).toEqual([
      expect.objectContaining({
        name: "Assistant Prompt Submitted",
        source: "typed",
        skills: [],
        user_input_length: 2,
      }),
      expect.objectContaining({
        name: "Assistant Response Generated",
        model: MODEL,
        sdk_version: SDK_VERSION,
        surface: "docs",
        entrypoint: "prompt-response",
        org_id: "o1",
        thread_id: "thread_1",
        request_id: stream.requestId,
        response_id: "resp_0",
        latency_ms: expect.any(Number),
        time_to_first_token_ms: expect.any(Number),
        tool_call_count: 0,
        source_count: 0,
        verified_answer: false,
        timestamp: expect.any(String),
      }),
    ]);
  });

  it("does not report tool outputs as new prompts", async () => {
    const { client, events } = makeTestClient({
      server: {
        respond: () => ({ status: 500, body: { error: "Down" } }),
      },
    });

    await client
      .streamResponse({
        model: MODEL,
        input: [{ type: "function_call_output", call_id: "c1", output: "{}" }],
      })
      .completed.catch(() => undefined);

    expect(events).toEqual([
      expect.objectContaining({
        name: "Assistant Response Failed",
        error_code: "server",
        retryable: true,
        http_status: 500,
      }),
    ]);
  });

  it("does not report a stateless tool continuation as a new prompt", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.streamResponse({
      model: MODEL,
      input: [
        { role: "user", content: "Show my clusters" },
        {
          type: "function_call",
          call_id: "c1",
          name: "list_clusters",
          arguments: "{}",
        },
        { type: "function_call_output", call_id: "c1", output: "[]" },
      ],
    }).completed;

    expect(events.map(({ name }) => name)).not.toContain(
      "Assistant Prompt Submitted"
    );
  });

  it("keeps working when onEvent throws", async () => {
    const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const { client } = makeTestClient({
      server: { respond: () => ANSWER },
      onEvent: () => {
        throw new Error("Broken analytics");
      },
      logger,
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    expect(logger.warn).toHaveBeenCalledWith("Reporting an event failed", {
      event: "Assistant Prompt Submitted",
      error: expect.any(Error),
    });
  });

  it("keeps working when the analytics getter throws while reporting", async () => {
    const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let isBroken = false;
    const { client } = makeTestClient({
      server: {
        respond: () => {
          isBroken = true;
          return ANSWER;
        },
      },
      analytics: () => {
        if (isBroken) throw new Error("Analytics not ready");
        return {};
      },
      onEvent: () => undefined,
      logger,
    });
    const stream = client.streamResponse({ model: MODEL, input: "Hi" });

    await expect(stream.completed).resolves.toMatchObject({ text: "Hello!" });
    expect(logger.warn).toHaveBeenCalledWith("Reporting an event failed", {
      event: "Assistant Response Generated",
      error: expect.any(Error),
    });
  });

  it("sends headers from an async getHeaders", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
      getHeaders: async () => ({ "X-CSRF-Token": "async" }),
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    expect(server.requests[0].headers.get("X-CSRF-Token")).toBe("async");
  });

  it("passes headers to fetch as a plain object that survives spreading", async () => {
    const server = createFakeAssistantServer({ respond: () => ANSWER });
    const spreadingFetch: typeof fetch = (input, init) =>
      server.fetch(input, { ...init, headers: { ...init?.headers } });
    const client = createAssistantClient({
      surface: "docs",
      fetch: spreadingFetch,
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    expect(server.requests[0].headers.get("Content-Type")).toBe(
      "application/json"
    );
  });

  it.each([
    ["more than 50 input items", { input: Array(51).fill(USER_ITEM) }],
    ["more than 30 tools", { input: "Hi", tools: Array(31).fill(TOOL) }],
    [
      "previousResponseId without store",
      { input: "Hi", previousResponseId: "r1" },
    ],
  ])("rejects %s before sending", async (_, request) => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await expect(
      client.streamResponse({ model: MODEL, ...request }).completed
    ).rejects.toMatchObject({ code: "bad-request", retryable: false });
    expect(server.requests).toHaveLength(0);
  });

  it("reports a failing getHeaders as a retryable network error", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
      getHeaders: async () => {
        throw new Error("Token refresh failed");
      },
    });

    await expect(
      client.streamResponse({ model: MODEL, input: "Hi" }).completed
    ).rejects.toMatchObject({ code: "network", retryable: true });
    expect(server.requests).toHaveLength(0);
  });

  it("keeps the code of an AssistantError thrown by getHeaders", async () => {
    const { client } = makeTestClient({
      server: { respond: () => ANSWER },
      getHeaders: async () => {
        throw new AssistantError({
          code: "unauthorized",
          message: "Sign in to continue",
        });
      },
    });

    await expect(
      client.streamResponse({ model: MODEL, input: "Hi" }).completed
    ).rejects.toMatchObject({ code: "unauthorized", retryable: false });
  });

  it("reports a fetch that rejects as a retryable network error", async () => {
    const { client } = makeTestClient({
      server: { respond: () => ANSWER },
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    await expect(
      client.streamResponse({ model: MODEL, input: "Hi" }).completed
    ).rejects.toMatchObject({ code: "network", retryable: true });
  });

  it("reports the time to the first token within the latency", async () => {
    const { client, events } = makeTestClient({
      server: {
        respond: () => [
          { type: "delay", ms: 20 },
          { type: "text", text: "Hello!" },
          { type: "delay", ms: 20 },
        ],
      },
    });

    await client.streamResponse({ model: MODEL, input: "Hi" }).completed;

    const generated = events.find(
      ({ name }) => name === "Assistant Response Generated"
    );
    expect(generated).toBeDefined();
    if (generated?.name !== "Assistant Response Generated") return;
    expect(generated.time_to_first_token_ms).toBeLessThan(generated.latency_ms);
  });

  it("reports the length of the latest user message", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.streamResponse({
      model: MODEL,
      input: [
        { role: "user", content: "First question" },
        { role: "assistant", content: "An answer" },
        { role: "user", content: [{ type: "input_text", text: "Follow up" }] },
      ],
    }).completed;

    expect(events[0]).toMatchObject({
      name: "Assistant Prompt Submitted",
      user_input_length: 9,
    });
  });

  it("reports feedback as positive or negative without the comment", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.submitFeedback("resp_1", { rating: true });
    await client.submitFeedback("resp_2", {
      rating: false,
      comment: "Wrong version",
      labels: ["outdated"],
    });

    expect(events).toEqual([
      expect.objectContaining({
        name: "Assistant Feedback Submitted",
        feedback: "positive",
        has_comment: false,
        message_length: 0,
        labels: [],
      }),
      expect.objectContaining({
        name: "Assistant Feedback Submitted",
        feedback: "negative",
        has_comment: true,
        message_length: "Wrong version".length,
        labels: ["outdated"],
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("Wrong version");
  });

  it("reports the submitted feedback when the caller edits it mid-request", async () => {
    const server = createFakeAssistantServer({ respond: () => ANSWER });
    const feedback: Feedback = { rating: true, labels: ["helpful"] };
    const events: AssistantEvent[] = [];
    const client = createAssistantClient({
      surface: "docs",
      fetch: (input, init) => {
        feedback.rating = false;
        feedback.labels?.push("outdated");
        return server.fetch(input, init);
      },
      onEvent: (event) => events.push(event),
    });

    await client.submitFeedback("resp_1", feedback);

    expect(events[0]).toMatchObject({
      feedback: "positive",
      labels: ["helpful"],
    });
  });

  it("submits feedback once with the session cookie", async () => {
    const server = createFakeAssistantServer({ respond: () => ANSWER });
    const { spy, calls } = spyOnFetch(server.fetch);
    const events: string[] = [];
    const client = createAssistantClient({
      surface: "docs",
      fetch: spy,
      onEvent: ({ name }) => events.push(name),
    });

    await client.submitFeedback("resp_1", {
      rating: false,
      comment: "Wrong version",
      labels: ["outdated"],
    });

    expect(server.requests[0]).toMatchObject({
      method: "POST",
      path: "/conversations/messages/resp_1/feedback",
      body: {
        rating: false,
        comment: "Wrong version",
        labels: ["outdated"],
      },
    });
    expect(server.requests[0].body).not.toHaveProperty(
      "alwaysStoreCommentOverride"
    );
    expect(calls[0].credentials).toBe("include");
    expect(events).toEqual(["Assistant Feedback Submitted"]);
  });

  it("keeps the comment override a streamed response asked for", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    const { id } = await client.streamResponse({
      model: MODEL,
      input: "Hi",
      privacy: { storeFeedbackComments: false },
    }).completed;

    await client.submitFeedback(id, { rating: true, comment: "Nice" });

    expect(server.requests.at(-1)?.body).toMatchObject({
      alwaysStoreCommentOverride: false,
    });
  });

  it("keeps the comment override the request had when it was sent", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    const request = {
      model: MODEL,
      input: "Hi",
      privacy: { storeFeedbackComments: false },
    };

    const stream = client.streamResponse(request);
    request.privacy.storeFeedbackComments = true;
    const { id } = await stream.completed;
    await client.submitFeedback(id, { rating: true, comment: "Nice" });

    expect(server.requests.at(-1)?.body).toMatchObject({
      alwaysStoreCommentOverride: false,
    });
  });

  it("keeps the context of a response stopped after it was created", async () => {
    const { client, server } = makeTestClient({
      server: {
        respond: () => [
          { type: "text", text: "Hel" },
          { type: "delay", ms: 1000 },
        ],
      },
    });
    const controller = new AbortController();
    const stream = client.streamResponse(
      {
        model: MODEL,
        input: "Hi",
        threadId: "thread_1",
        privacy: { storeFeedbackComments: false },
      },
      { signal: controller.signal }
    );
    const { value: created } = await stream[Symbol.asyncIterator]().next();
    if (created?.type !== "response.created") {
      throw new Error("Expected response.created first");
    }
    controller.abort();
    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });

    await client.submitFeedback(created.response.id, {
      rating: true,
      comment: "Nice",
    });

    const feedbackRequest = server.requests.at(-1);
    expect(feedbackRequest?.body).toMatchObject({
      alwaysStoreCommentOverride: false,
    });
    expect(feedbackRequest?.headers.get(CLIENT_THREAD_ID_HEADER)).toBe(
      "thread_1"
    );
  });

  it("rejects a second submission for the same response without sending it", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    await client.submitFeedback("resp_1", { rating: true });

    await expect(
      client.submitFeedback("resp_1", { rating: false })
    ).rejects.toMatchObject({ code: "bad-request" });
    expect(server.requests).toHaveLength(1);
  });

  it("sends feedback for responses evicted past the tracking limit", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    for (let i = 0; i <= MAX_TRACKED_RESPONSES; i++) {
      await client.submitFeedback(`resp_${i}`, { rating: true });
    }

    const sent = server.requests.length;

    await client
      .submitFeedback("resp_0", { rating: true })
      .catch(() => undefined);
    expect(server.requests).toHaveLength(sent + 1);
    await expect(
      client.submitFeedback(`resp_${MAX_TRACKED_RESPONSES}`, { rating: true })
    ).rejects.toMatchObject({ code: "bad-request" });
    expect(server.requests).toHaveLength(sent + 1);
  });

  it("allows another submission after one fails", async () => {
    let failures = 1;
    const { client, server } = makeTestClient({
      server: {
        respond: () => ANSWER,
        failWith: () => (failures-- > 0 ? 500 : undefined),
      },
    });

    await expect(
      client.submitFeedback("resp_1", { rating: true })
    ).rejects.toMatchObject({ code: "server" });
    await client.submitFeedback("resp_1", { rating: true });

    expect(server.requests).toHaveLength(2);
  });

  it("reports feedback with the entrypoint and thread of its response", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });
    const { id } = await client.streamResponse({
      model: MODEL,
      input: "Hi",
      entrypoint: "query-insights-query-analysis",
      threadId: "thread_1",
    }).completed;

    await client.submitFeedback(id, { rating: true });

    expect(events.at(-1)).toMatchObject({
      name: "Assistant Feedback Submitted",
      entrypoint: "query-insights-query-analysis",
      thread_id: "thread_1",
      response_id: id,
    });
  });

  it("rejects invalid feedback without sending it", async () => {
    const { client, server } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await expect(
      client.submitFeedback("resp_1", { rating: true, labels: ["has space"] })
    ).rejects.toMatchObject({ code: "bad-request" });
    expect(server.requests).toHaveLength(0);
  });

  it("sends an empty comment as no comment", async () => {
    const { client, server, events } = makeTestClient({
      server: { respond: () => ANSWER },
    });

    await client.submitFeedback("resp_1", { rating: true, comment: "" });

    expect(server.requests[0].body).toEqual({ rating: true });
    expect(events[0]).toMatchObject({ has_comment: false });
  });

  it("rejects with a typed error and reports nothing when feedback fails", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ANSWER, failWith: () => 500 },
    });

    await expect(
      client.submitFeedback("resp_1", { rating: true })
    ).rejects.toMatchObject({ name: "AssistantError", code: "server" });
    expect(events).toEqual([]);
  });

  it("lists skills", async () => {
    const skill = { name: "mongodb-query", description: "Writes queries" };
    const { client } = makeTestClient({
      server: { respond: () => ANSWER, skillCatalog: [skill] },
    });

    expect(await client.listSkills()).toEqual([skill]);
  });

  it.each([
    ["a body that is not JSON", "<html>Gateway</html>"],
    ["an unexpected shape", JSON.stringify({ skills: "none" })],
  ])("rejects a skill catalogue with %s as a server error", async (_, text) => {
    const client = createAssistantClient({
      surface: "docs",
      fetch: async () => new Response(text, { status: 200 }),
    });

    await expect(client.listSkills()).rejects.toMatchObject({
      name: "AssistantError",
      code: "server",
      requestId: expect.stringMatching(REQUEST_ID_RE),
    });
  });

  it("rejects with a typed error when listing skills fails", async () => {
    const { client } = makeTestClient({
      server: { respond: () => ANSWER, failWith: () => 503 },
    });

    await expect(client.listSkills()).rejects.toMatchObject({
      code: "server",
      httpStatus: 503,
    });
  });

  it("stops listing skills when the signal aborts", async () => {
    const { client } = makeTestClient({ server: { respond: () => ANSWER } });
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.listSkills({ signal: controller.signal })
    ).rejects.toMatchObject({ code: "aborted" });
  });

  it("reports failures with a typed error", async () => {
    const { client, events } = makeTestClient({
      server: { respond: () => ({ status: 429, body: { error: "Slow" } }) },
    });

    const error: AssistantError = await client
      .streamResponse({ model: MODEL, input: "Hi" })
      .completed.catch((streamError) => streamError);

    expect(error.name).toBe("AssistantError");
    expect(eventNames(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Failed",
    ]);
  });
});

describe("client internals key", () => {
  it("is a global registry symbol shared across module copies", () => {
    const { client } = makeTestClient({ server: { respond: () => ANSWER } });
    const sharedKey = Symbol.for(CLIENT_INTERNALS_KEY);
    expect(Object.getOwnPropertySymbols(client)).toContain(sharedKey);
  });
});
