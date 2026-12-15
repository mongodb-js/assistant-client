import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  REQUEST_ORIGIN_HEADER,
  RESPONSES_PATH,
  SERVER_ERROR_CODE,
} from "@mongodb-js/assistant-protocol";
import {
  createFakeAssistantServer,
  type FakeAssistantServer,
  type FakeStep,
} from "./index.js";

/** Recorded by `responsesStream.contract.test.ts` in chatbot-server-mongodb-public. */
const SERVER_STREAMS: Record<string, string> = JSON.parse(
  readFileSync(
    new URL("../fixtures/serverStreams.json", import.meta.url),
    "utf8"
  )
);

/** The request the recordings answer. */
const RECORDED_REQUEST = {
  model: "mongodb-chat-latest",
  input: "How do indexes work?",
  store: false,
  stream: true,
  metadata: { trace: "minimal", surface: "docs" },
};
const ANSWER = "An index speeds up queries.";
const REFERENCES = [
  {
    url: "https://www.mongodb.com/docs/manual/indexes/",
    title: "Indexes",
  },
];
const RESPONSE_ID = "<response>";
const CONVERSATION_ID = "<conversation>";
const TIMESTAMP = 0;
const ORIGIN_HEADERS = { [REQUEST_ORIGIN_HEADER]: "docs" };

/** Fake steps for each recording the fake can reproduce. */
const SCENARIO_STEPS: Record<string, FakeStep[]> = {
  textWithReferences: [
    { type: "references", references: REFERENCES },
    { type: "text", text: ANSWER },
  ],
  textAroundSearch: [
    { type: "text", text: "Let me search. " },
    { type: "references", references: REFERENCES },
    { type: "text", text: ANSWER },
  ],
  skillThenText: [
    {
      type: "skill_call",
      skillName: "mongodb-schema-design",
      callId: "skill_1",
    },
    { type: "text", text: "Embed the line items." },
  ],
  clientToolCall: [
    { type: "text", text: "Let me check." },
    {
      type: "function_call",
      name: "list_clusters",
      arguments: { projectId: "p1" },
      callId: "call_1",
    },
  ],
  badRequestErrorFromRoute: [
    {
      type: "error",
      code: SERVER_ERROR_CODE.INVALID_REQUEST,
      message: "Invalid tool arguments",
    },
  ],
  serverErrorFromRoute: [{ type: "error", message: "Something went wrong" }],
};

type StreamEvent = Record<string, unknown>;

const DELTA_SUFFIX = ".delta";

function isRecord(value: unknown): value is StreamEvent {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEvents(body: string): StreamEvent[] {
  return body
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      return JSON.parse(data?.slice("data: ".length) ?? "{}");
    });
}

function normalizeValue({
  value,
  responseId,
}: {
  value: unknown;
  responseId: unknown;
}): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue({ value: item, responseId }));
  }
  if (isRecord(value)) return normalizeRecord({ record: value, responseId });
  return value === responseId ? RESPONSE_ID : value;
}

/** Keeps the usage fields and their types; the counts vary between runs. */
function zeroNumbers(value: unknown): unknown {
  if (typeof value === "number") return 0;
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, zeroNumbers(field)])
  );
}

function normalizeRecord({
  record,
  responseId,
}: {
  record: StreamEvent;
  responseId: unknown;
}): StreamEvent {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => key !== "sequence_number")
      .map(([key, value]) => {
        switch (key) {
          case "conversation_id":
            return [key, CONVERSATION_ID];
          case "conversation":
            return [key, { id: CONVERSATION_ID }];
          case "created_at":
            return [key, TIMESTAMP];
          case "usage":
            return [key, zeroNumbers(value)];
          case "message":
            return [key, typeof value];
          default:
            return [key, normalizeValue({ value, responseId })];
        }
      })
  );
}

/**
  Keeps what clients depend on: event order, field names, and content.
  Drops values that vary between runs (ids, timestamps, sequence numbers,
  usage numbers, and error messages) and merges consecutive deltas, whose
  chunking is up to the model.
 */
function normalize(events: StreamEvent[]): StreamEvent[] {
  const created = events[0]?.response;
  const responseId = isRecord(created) ? created.id : undefined;
  return events
    .map((event) => normalizeRecord({ record: event, responseId }))
    .reduce<StreamEvent[]>((merged, event) => {
      const previous = merged.at(-1);
      if (
        previous &&
        typeof event.type === "string" &&
        event.type.endsWith(DELTA_SUFFIX) &&
        previous.type === event.type
      ) {
        previous.delta = `${String(previous.delta)}${String(event.delta)}`;
        return merged;
      }
      return [...merged, event];
    }, []);
}

/** POSTs the recorded request, with `overrides` merged into its body. */
function postResponse({
  server,
  overrides,
  signal,
}: {
  server: FakeAssistantServer;
  overrides?: object;
  signal?: AbortSignal;
}): Promise<Response> {
  return server.fetch(RESPONSES_PATH, {
    method: "POST",
    headers: ORIGIN_HEADERS,
    body: JSON.stringify({ ...RECORDED_REQUEST, ...overrides }),
    signal,
  });
}

async function fakeStream(steps: FakeStep[]): Promise<string> {
  const server = createFakeAssistantServer({ respond: () => steps });
  return (await postResponse({ server })).text();
}

const COMPLETED_EVENT_RE = /event: response\.completed/;
const CHUNK_SIZE_RE = /chunkSize must be a positive integer/;

describe("createFakeAssistantServer", () => {
  it.each(Object.entries(SCENARIO_STEPS))(
    "streams %s like the recorded server",
    async (scenario, steps) => {
      expect(normalize(parseEvents(await fakeStream(steps)))).toEqual(
        normalize(parseEvents(SERVER_STREAMS[scenario]))
      );
    }
  );

  it("continues a stored conversation only from its latest response", async () => {
    const server = createFakeAssistantServer({
      respond: () => [{ type: "text", text: "Ok" }],
    });
    const send = (previousResponseId?: string) =>
      postResponse({
        server,
        overrides: { store: true, previous_response_id: previousResponseId },
      });

    await (await send()).text();
    await (await send("resp_0")).text();

    expect((await send("resp_0")).status).toBe(400);
    expect((await send("resp_missing")).status).toBe(404);
    expect((await send("resp_1")).status).toBe(200);
  });

  it("echoes the requested reasoning summary like the server", async () => {
    const server = createFakeAssistantServer({
      respond: () => [{ type: "text", text: "Ok" }],
    });

    const response = await postResponse({
      server,
      overrides: { reasoning: { effort: "low", summary: "detailed" } },
    });

    expect(parseEvents(await response.text())[0]).toMatchObject({
      response: { reasoning: { effort: "low", summary: "detailed" } },
    });
  });

  it("keeps the latest response when a continuation fails", async () => {
    const server = createFakeAssistantServer({
      respond: ({ index }) =>
        index === 1
          ? [{ type: "error", message: "Model failed" }]
          : [{ type: "text", text: "Ok" }],
    });
    const send = (previousResponseId?: string) =>
      postResponse({
        server,
        overrides: { store: true, previous_response_id: previousResponseId },
      });

    await (await send()).text();
    await (await send("resp_0")).text();

    expect((await send("resp_0")).status).toBe(200);
  });

  it.each([
    [{ store: false, previous_response_id: "resp_0" }],
    [{ store: true, previous_response_id: "resp_0", conversation: "conv_0" }],
  ])("rejects a continuation the server rejects (%j)", async (continuation) => {
    const server = createFakeAssistantServer({
      respond: () => [{ type: "text", text: "Ok" }],
    });
    const send = (overrides: object) => postResponse({ server, overrides });

    await (await send({ store: true })).text();

    expect((await send(continuation)).status).toBe(400);
  });

  it("streams through a delay step", async () => {
    const server = createFakeAssistantServer({
      respond: () => [
        { type: "delay", ms: 1 },
        { type: "text", text: "Hello" },
      ],
    });

    const response = await postResponse({ server });

    expect(await response.text()).toMatch(COMPLETED_EVENT_RE);
  });

  it("reads the method, headers, and body from a Request", async () => {
    const respond = vi.fn(() => [{ type: "text" as const, text: "Hello" }]);
    const server = createFakeAssistantServer({ respond });

    const response = await server.fetch(
      new Request(`http://localhost${RESPONSES_PATH}`, {
        method: "POST",
        headers: ORIGIN_HEADERS,
        body: JSON.stringify(RECORDED_REQUEST),
      })
    );

    expect(response.status).toBe(200);
    expect(respond).toHaveBeenCalledOnce();
    expect(server.requests[0]).toMatchObject({
      method: "POST",
      body: RECORDED_REQUEST,
    });
  });

  it("aborts with a Request's signal", async () => {
    const controller = new AbortController();
    const server = createFakeAssistantServer({
      respond: () => [{ type: "delay", ms: 1000 }],
    });

    const response = await server.fetch(
      new Request(`http://localhost${RESPONSES_PATH}`, {
        method: "POST",
        headers: ORIGIN_HEADERS,
        body: JSON.stringify(RECORDED_REQUEST),
        signal: controller.signal,
      })
    );
    controller.abort();

    await expect(response.text()).rejects.toThrow();
  });

  it.each([0, -1, 1.5])("rejects a chunkSize of %s", async (chunkSize) => {
    await expect(
      fakeStream([{ type: "text", text: "Hello", chunkSize }])
    ).rejects.toThrow(CHUNK_SIZE_RE);
  });
});

describe("event delays", () => {
  it("leave only the body's abort listener once the stream ends", async () => {
    const { signal } = new AbortController();
    const addListener = vi.spyOn(signal, "addEventListener");
    const removeListener = vi.spyOn(signal, "removeEventListener");
    const server = createFakeAssistantServer({
      respond: () => [{ type: "text", text: "Hello there", chunkSize: 1 }],
      eventDelayMs: 1,
    });

    const response = await postResponse({ server, signal });
    await response.text();

    expect(
      addListener.mock.calls.length - removeListener.mock.calls.length
    ).toBe(1);
  });
});
