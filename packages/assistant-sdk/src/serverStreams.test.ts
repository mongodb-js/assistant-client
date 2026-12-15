import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAssistant } from "./assistant.js";
import { createAssistantClient } from "./client.js";
import { AssistantError, type AssistantErrorCode } from "./errors.js";
import { getMessageText, getToolCalls } from "./messages.js";
import type { AssistantTool } from "./tools.js";

type Scenario =
  | "textWithReferences"
  | "skillThenText"
  | "textSegmentWithoutDeltas"
  | "clientToolCall"
  | "textAroundSearch"
  | "modelFailsMidText"
  | "badRequestErrorFromRoute"
  | "serverErrorFromRoute"
  | "responseTimeoutAfterText";

/**
  SSE bodies written by the server's own stream code. Recorded by
  `responsesStream.contract.test.ts` in chatbot-server-mongodb-public,
  which fails when the server's stream changes.
 */
const SERVER_STREAMS: Record<Scenario, string> = JSON.parse(
  readFileSync(
    new URL("./fixtures/serverStreams.json", import.meta.url),
    "utf8"
  )
);

/** Answers each `/responses` request with the next recorded stream. */
function replayServer(...scenarios: Scenario[]) {
  const bodies: unknown[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(SERVER_STREAMS[scenarios[bodies.length - 1]], {
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  const client = createAssistantClient({ surface: "docs", fetch });
  return { client, bodies };
}

const REQUEST = { model: "mongodb-chat-latest", input: "Hi" };
const RESPONSE_ID = "0000000000000000000000a2";
const CLIENT_TOOL_NAME = "list_clusters";
const CLIENT_CALL_ID = "call_1";
const SKILL_NAME = "mongodb-schema-design";
const ANSWER_TEXT = "An index speeds up queries.";
const LLM_NOT_WORKING_RE = /my chat functionality is not working/;

describe("recorded server streams", () => {
  it("reads the id and usage from the server's response.completed", async () => {
    const { client } = replayServer("textWithReferences");

    const response = await client.streamResponse(REQUEST).completed;

    expect(response).toMatchObject({
      id: RESPONSE_ID,
      usage: { inputTokens: 1200, outputTokens: 40 },
    });
  });

  it("lists a source once although the server sends it twice", async () => {
    const { client } = replayServer("textWithReferences");

    const response = await client.streamResponse(REQUEST).completed;

    expect(response).toMatchObject({
      text: ANSWER_TEXT,
      sources: [
        {
          url: "https://www.mongodb.com/docs/manual/indexes/",
          title: "Indexes",
        },
      ],
    });
  });

  it("reports a server-run skill and completes it with its URL", async () => {
    const { client } = replayServer("skillThenText");
    const assistant = createAssistant({ client });

    await assistant.sendMessage("Review my schema");

    const [, message] = assistant.getSnapshot().messages;
    expect(message.parts).toEqual([
      {
        type: "skill",
        name: SKILL_NAME,
        url: `https://github.com/mongodb/agent-skills/blob/main/skills/${SKILL_NAME}/SKILL.md`,
        status: "complete",
      },
      { type: "text", text: "Embed the line items." },
    ]);
  });

  it("does not repeat earlier text for a segment without deltas", async () => {
    const { client } = replayServer("textSegmentWithoutDeltas");

    const response = await client.streamResponse(REQUEST).completed;

    expect(response.text).toBe("First answer.");
  });

  it("keeps each text segment once although the server repeats earlier text", async () => {
    const { client } = replayServer("textAroundSearch");

    const response = await client.streamResponse(REQUEST).completed;

    expect(response.text).toBe(`Let me search. \n\n${ANSWER_TEXT}`);
  });

  it("completes with the server's not-working answer when the model fails mid-text", async () => {
    const { client } = replayServer("modelFailsMidText");

    const response = await client.streamResponse(REQUEST).completed;

    expect(response.text).toMatch(LLM_NOT_WORKING_RE);
  });

  it("runs a client tool and answers the server's call", async () => {
    const { client, bodies } = replayServer(
      "clientToolCall",
      "textWithReferences"
    );
    const listClusters: AssistantTool = {
      name: CLIENT_TOOL_NAME,
      description: "Lists clusters.",
      inputSchema: { type: "object" },
      strict: false,
      execute: async (input) => [{ name: "Cluster0", input }],
    };
    const assistant = createAssistant({
      client,
      prepareTurn: () => ({ tools: [listClusters] }),
      privacy: { store: true },
    });

    await assistant.sendMessage("What clusters do I have?");

    const [, message] = assistant.getSnapshot().messages;
    expect(getToolCalls(message)).toEqual([
      expect.objectContaining({
        id: CLIENT_CALL_ID,
        status: "succeeded",
        input: { projectId: "p1" },
      }),
    ]);
    expect(getMessageText(message)).toBe(`Let me check.\n\n${ANSWER_TEXT}`);
    expect(bodies[1]).toMatchObject({
      previous_response_id: RESPONSE_ID,
      input: [
        {
          type: "function_call_output",
          call_id: CLIENT_CALL_ID,
          output: '[{"name":"Cluster0","input":{"projectId":"p1"}}]',
        },
      ],
    });
  });

  it.each<[Scenario, AssistantErrorCode, boolean, string]>([
    [
      "badRequestErrorFromRoute",
      "bad-request",
      false,
      "Invalid tool arguments",
    ],
    [
      "serverErrorFromRoute",
      "server",
      true,
      "The model provider is unavailable",
    ],
    ["responseTimeoutAfterText", "server", true, "Response timeout"],
  ])(
    "rejects %s with a %s AssistantError",
    async (scenario, code, retryable, message) => {
      const { client } = replayServer(scenario);

      const completed = client.streamResponse(REQUEST).completed;

      await expect(completed).rejects.toBeInstanceOf(AssistantError);
      await expect(completed).rejects.toMatchObject({
        code,
        retryable,
        message,
      });
    }
  );
});
