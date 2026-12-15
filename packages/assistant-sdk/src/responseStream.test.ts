import { describe, expect, it, vi } from "vitest";
import {
  REQUEST_ORIGIN_HEADER,
  RESPONSES_PATH,
  type ResponseStreamEvent,
} from "@mongodb-js/assistant-protocol";
import { AssistantError } from "./errors.js";
import { createResponseStream } from "./responseStream.js";
import { createFakeAssistantServer, type FakeStep } from "./testing/index.js";

const REQUEST_ID = "req_1";

/** An event stream of `data`, ended by `end` once it has been read. */
function sseResponse({
  data,
  end,
}: {
  data: readonly string[];
  end?: () => Promise<void>;
}): Response {
  const encoder = new TextEncoder();
  let isEnqueued = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!isEnqueued) {
          isEnqueued = true;
          data.forEach((item) =>
            controller.enqueue(encoder.encode(`data: ${item}\n\n`))
          );
          return;
        }
        if (!end) return new Promise<void>(() => undefined);
        try {
          await end();
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    })
  );
}

const toData = (events: readonly ResponseStreamEvent[]) =>
  events.map((event) => JSON.stringify(event));

function streamSteps(
  steps: readonly FakeStep[],
  { signal }: { signal?: AbortSignal } = {}
) {
  const server = createFakeAssistantServer({ respond: () => steps });
  return createResponseStream({
    requestId: REQUEST_ID,
    signal,
    open: () =>
      server.fetch(RESPONSES_PATH, {
        method: "POST",
        headers: { [REQUEST_ORIGIN_HEADER]: "docs" },
        body: JSON.stringify({
          model: "mongodb-chat-latest",
          input: "What is an index?",
          store: false,
          stream: true,
        }),
        signal,
      }),
  });
}

async function collectEvents(stream: AsyncIterable<ResponseStreamEvent>) {
  const events: ResponseStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function collectTypes(stream: AsyncIterable<ResponseStreamEvent>) {
  const types: string[] = [];
  for await (const event of stream) types.push(event.type);
  return types;
}

describe("createResponseStream", () => {
  it("builds the completed response from text, sources and usage", async () => {
    const stream = streamSteps([
      { type: "text", text: "Indexes speed up queries.", chunkSize: 5 },
      {
        type: "references",
        references: [{ url: "https://mongodb.com/docs", title: "Docs" }],
      },
    ]);

    await expect(stream.completed).resolves.toMatchObject({
      id: "resp_0",
      text: "Indexes speed up queries.",
      functionCalls: [],
      sources: [{ url: "https://mongodb.com/docs", title: "Docs" }],
      usage: { inputTokens: 10, outputTokens: 20 },
    });
    expect(stream.requestId).toBe(REQUEST_ID);
  });

  it("collects client function calls", async () => {
    const stream = streamSteps([
      {
        type: "function_call",
        name: "list_clusters",
        arguments: { projectId: "p1" },
        callId: "call_1",
      },
    ]);

    const { functionCalls } = await stream.completed;

    expect(functionCalls).toEqual([
      {
        callId: "call_1",
        name: "list_clusters",
        arguments: '{"projectId":"p1"}',
      },
    ]);
  });

  it("collects skills, promotions and the verified answer, and joins text segments", async () => {
    const stream = streamSteps([
      { type: "skill_call", skillName: "mongodb-query" },
      { type: "text", text: "First." },
      { type: "text", text: "Second." },
      {
        type: "promotion",
        promotion: {
          type: "course",
          title: "Indexing",
          text: "Learn indexing.",
          url: "https://learn.mongodb.com/indexing",
        },
      },
      { type: "verified_answer", id: "va_1" },
    ]);

    await expect(stream.completed).resolves.toMatchObject({
      text: "First.\n\nSecond.",
      skillsUsed: ["mongodb-query"],
      promotions: [{ id: "course:Indexing", type: "course" }],
      verifiedAnswer: { id: "va_1" },
    });
  });

  it("lists a skill called twice once", async () => {
    const stream = streamSteps([
      { type: "skill_call", skillName: "mongodb-query" },
      { type: "skill_call", skillName: "mongodb-query" },
      { type: "text", text: "Answer" },
    ]);

    expect((await stream.completed).skillsUsed).toEqual(["mongodb-query"]);
  });

  it("keeps each source once", async () => {
    const source = { url: "https://mongodb.com/docs", title: "Docs" };
    const stream = streamSteps([
      { type: "text", text: "Answer" },
      { type: "references", references: [source, source] },
    ]);

    expect((await stream.completed).sources).toEqual([source]);
  });

  it("replays every event to each iterator", async () => {
    const stream = streamSteps([{ type: "text", text: "Hello" }]);
    await stream.completed;

    const [first, second] = await Promise.all([
      collectTypes(stream),
      collectTypes(stream),
    ]);

    expect(first).toEqual(second);
    expect(first.at(-1)).toBe("response.completed");
  });

  it("rejects with the stream error's code", async () => {
    const stream = streamSteps([
      { type: "error", code: "rate_limit_error", message: "Slow down" },
    ]);

    await expect(stream.completed).rejects.toMatchObject({
      code: "rate-limited",
      retryable: true,
      requestId: REQUEST_ID,
    });
    await expect(collectTypes(stream)).rejects.toBeInstanceOf(AssistantError);
  });

  it("rejects a stream that ends before it completes", async () => {
    const stream = streamSteps([
      { type: "text", text: "Partial" },
      { type: "disconnect" },
    ]);

    await expect(stream.completed).rejects.toMatchObject({
      code: "stream-interrupted",
    });
  });

  it("keeps a completed response when the connection drops afterwards", async () => {
    const completedEvents = await collectEvents(
      streamSteps([{ type: "text", text: "Done" }])
    );
    const stream = createResponseStream({
      requestId: REQUEST_ID,
      open: async () =>
        sseResponse({
          data: toData(completedEvents),
          end: () => Promise.reject(new TypeError("network error")),
        }),
    });

    await expect(stream.completed).resolves.toMatchObject({ text: "Done" });
  });

  it("waits for the server to close the stream after response.completed", async () => {
    const completedEvents = await collectEvents(
      streamSteps([{ type: "text", text: "Done" }])
    );
    let closeStream: () => void = () => undefined;
    const isClosed = new Promise<void>((resolve) => (closeStream = resolve));
    let isSettled = false;
    const stream = createResponseStream({
      requestId: REQUEST_ID,
      open: async () =>
        sseResponse({ data: toData(completedEvents), end: () => isClosed }),
    });
    void stream.completed.then(() => (isSettled = true));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isSettled).toBe(false);
    closeStream();

    await expect(stream.completed).resolves.toMatchObject({ text: "Done" });
  });

  it("rejects as aborted when the signal aborts", async () => {
    const controller = new AbortController();
    const stream = streamSteps(
      [
        { type: "text", text: "Slow" },
        { type: "delay", ms: 1000 },
      ],
      { signal: controller.signal }
    );

    controller.abort();

    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
  });

  it("rejects as aborted after some events were read", async () => {
    const controller = new AbortController();
    const stream = streamSteps(
      [
        { type: "text", text: "Slow" },
        { type: "delay", ms: 1000 },
        { type: "text", text: "Never" },
      ],
      { signal: controller.signal }
    );
    const types: string[] = [];

    await expect(
      (async () => {
        for await (const event of stream) {
          types.push(event.type);
          if (event.type === "response.output_text.delta") controller.abort();
        }
      })()
    ).rejects.toMatchObject({ code: "aborted" });
    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
    expect(types).not.toContain("response.completed");
  });

  it("completes past data that isn't a known event", async () => {
    const completedEvents = await collectEvents(
      streamSteps([{ type: "text", text: "Done" }])
    );
    const unknownEvent = JSON.stringify({
      type: "response.reasoning_summary_text.delta",
      delta: "Thinking",
    });
    const stream = createResponseStream({
      requestId: REQUEST_ID,
      open: async () =>
        sseResponse({
          data: [unknownEvent, ...toData(completedEvents), "[DONE]"],
          end: () => Promise.resolve(),
        }),
    });

    await expect(stream.completed).resolves.toMatchObject({ text: "Done" });
  });

  it("removes its abort listener once settled", async () => {
    const { signal } = new AbortController();
    const addListener = vi.spyOn(signal, "addEventListener");
    const removeListener = vi.spyOn(signal, "removeEventListener");
    const completedEvents = await collectEvents(
      streamSteps([{ type: "text", text: "Done" }])
    );

    await createResponseStream({
      requestId: REQUEST_ID,
      signal,
      open: async () =>
        sseResponse({
          data: toData(completedEvents),
          end: () => Promise.resolve(),
        }),
    }).completed;

    const added = addListener.mock.calls.map(([, listener]) => listener);
    const removed = removeListener.mock.calls.map(([, listener]) => listener);
    expect(removed).toHaveLength(added.length);
    expect(removed).toEqual(expect.arrayContaining(added));
  });
});

const hang = (): Promise<never> => new Promise(() => undefined);

describe("a fetch that ignores its signal", () => {
  it.each([
    ["before the response", hang],
    ["while reading the body", async () => new Response(new ReadableStream())],
  ])("still stops on abort %s", async (_, open) => {
    const controller = new AbortController();
    const stream = createResponseStream({
      requestId: REQUEST_ID,
      signal: controller.signal,
      open,
    });

    controller.abort();

    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
    await expect(collectEvents(stream)).rejects.toMatchObject({
      code: "aborted",
    });
  });

  it("cancels a response that arrives after the abort", async () => {
    const controller = new AbortController();
    let respond: (response: Response) => void = () => undefined;
    let isCancelled = false;
    const stream = createResponseStream({
      requestId: REQUEST_ID,
      signal: controller.signal,
      open: () => new Promise<Response>((resolve) => (respond = resolve)),
    });

    controller.abort();
    await expect(stream.completed).rejects.toMatchObject({ code: "aborted" });
    respond(
      new Response(
        new ReadableStream({
          cancel() {
            isCancelled = true;
          },
        })
      )
    );

    await vi.waitFor(() => expect(isCancelled).toBe(true));
  });
});
