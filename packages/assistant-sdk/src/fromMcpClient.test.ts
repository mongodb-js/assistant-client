import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_CALL_TIMEOUT_MS, fromMcpClient } from "./fromMcpClient.js";
import { getToolCalls } from "./messages.js";
import type { FakeStep } from "./testing/index.js";
import { makeTestAssistant, waitForSnapshot } from "./testUtils.js";

const DOCUMENTS = [{ title: "Jaws" }];
/** Not listed, but callable: the server never answers it. */
const WAIT_FOREVER_TOOL = "wait-forever";
/** Not listed, but callable: fails without explaining why. */
const FAIL_SILENTLY_TOOL = "fail-silently";

/** A MongoDB MCP server look-alike. */
async function connectMcpServer() {
  const calledTools: string[] = [];
  const server = new Server(
    { name: "mongodb", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "find",
        description: "Finds documents.",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
      {
        name: "drop-collection",
        description: "Drops a collection.",
        inputSchema: { type: "object" },
        annotations: { destructiveHint: true },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    calledTools.push(params.name);
    if (params.name === WAIT_FOREVER_TOOL) return new Promise(() => undefined);
    if (params.name === FAIL_SILENTLY_TOOL) {
      return { content: [], isError: true };
    }
    if (params.name === "find") {
      return {
        content: [{ type: "text", text: JSON.stringify(DOCUMENTS) }],
        structuredContent: { documents: DOCUMENTS },
      };
    }
    return { content: [{ type: "text", text: "Dropped movies." }] };
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "assistant", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return { connection: fromMcpClient(client), calledTools };
}

const CALL_OPTIONS = {
  signal: new AbortController().signal,
  toolCallId: "call_1",
};

describe("fromMcpClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists tools and returns call results", async () => {
    const { connection } = await connectMcpServer();

    expect((await connection.listTools()).map(({ name }) => name)).toEqual([
      "find",
      "drop-collection",
    ]);
    expect(
      await connection.callTool({ name: "find", arguments: {} }, CALL_OPTIONS)
    ).toMatchObject({ structuredContent: { documents: DOCUMENTS } });
  });

  it("fails a call whose server never answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { connection } = await connectMcpServer();

    const call = connection.callTool(
      { name: WAIT_FOREVER_TOOL, arguments: {} },
      CALL_OPTIONS
    );
    const failure = expect(call).rejects.toThrow(
      `did not finish within ${MCP_CALL_TIMEOUT_MS} ms`
    );
    await vi.advanceTimersByTimeAsync(MCP_CALL_TIMEOUT_MS);

    await failure;
  });

  it("stops a call when its signal aborts", async () => {
    const { connection, calledTools } = await connectMcpServer();
    const controller = new AbortController();

    const call = connection.callTool(
      { name: WAIT_FOREVER_TOOL, arguments: {} },
      { signal: controller.signal, toolCallId: "call_wait" }
    );
    await vi.waitFor(() => expect(calledTools).toContain(WAIT_FOREVER_TOOL));
    controller.abort();

    await expect(call).rejects.toThrow();
  });
});

describe("local MCP servers", () => {
  const respond =
    (toolName: string) =>
    ({ index }: { index: number }): FakeStep[] =>
      index === 0
        ? [
            {
              type: "function_call",
              name: toolName,
              arguments: {},
              callId: "call_1",
            },
          ]
        : [{ type: "text", text: "Done." }];

  it("sends MCP tools as function tools and runs the call", async () => {
    const { connection } = await connectMcpServer();
    const { assistant, server } = makeTestAssistant({
      server: { respond: respond("find") },
      prepareTurn: () => ({
        mcpServers: [{ type: "client", name: "mongodb", connection }],
      }),
    });

    await assistant.sendMessage("Find movies");

    const [first, second] = server.responseBodies();
    expect(
      first.tools?.map((tool) => tool.type === "function" && tool.name)
    ).toEqual(["find", "drop-collection"]);
    expect(second.input.at(-1)).toEqual({
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({ documents: DOCUMENTS }),
    });
    expect(getToolCalls(assistant.getSnapshot().messages[1])).toEqual([
      expect.objectContaining({
        name: "find",
        source: "client-mcp",
        serverName: "mongodb",
        status: "succeeded",
      }),
    ]);
  });

  it.each([
    ["approve", "succeeded", "Dropped movies."],
    ["reject", "rejected", "The user rejected this tool call."],
  ] as const)(
    "asks for approval of destructive tools and handles %s",
    async (decision, status, expectedOutput) => {
      const { connection, calledTools } = await connectMcpServer();
      const { assistant, server, events } = makeTestAssistant({
        server: { respond: respond("drop-collection") },
        prepareTurn: () => ({
          mcpServers: [{ type: "client", name: "mongodb", connection }],
        }),
      });

      const sent = assistant.sendMessage("Drop movies");
      const { pendingApprovals } = await waitForSnapshot({
        assistant,
        predicate: ({ status }) => status === "awaiting-approval",
      });
      expect(pendingApprovals[0].approval).toEqual({ kind: "policy" });
      expect(
        events.find(({ name }) => name === "Assistant Tool Approval Shown")
      ).toMatchObject({ tool_source: "client-mcp", server_name: "mongodb" });
      assistant.respondToApproval("call_1", { type: decision });
      await sent;

      const [toolCall] = getToolCalls(assistant.getSnapshot().messages[1]);
      expect(toolCall.status).toBe(status);
      expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
        output: expect.stringContaining(expectedOutput),
      });
      expect(calledTools).toEqual(
        decision === "approve" ? ["drop-collection"] : []
      );
    }
  );

  it("names the tool when a failed call doesn't explain itself", async () => {
    const { connection } = await connectMcpServer();
    const { assistant, server } = makeTestAssistant({
      server: { respond: respond(FAIL_SILENTLY_TOOL) },
      prepareTurn: () => ({
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection: {
              listTools: async () => [
                {
                  name: FAIL_SILENTLY_TOOL,
                  inputSchema: { type: "object" },
                  annotations: { readOnlyHint: true },
                },
              ],
              callTool: connection.callTool,
            },
          },
        ],
      }),
    });

    await assistant.sendMessage("Try it");

    expect(getToolCalls(assistant.getSnapshot().messages[1])[0]).toMatchObject({
      status: "failed",
      error: `The tool "${FAIL_SILENTLY_TOOL}" failed.`,
    });
    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: JSON.stringify({
        error: `The tool "${FAIL_SILENTLY_TOOL}" failed.`,
      }),
    });
  });

  it("filters tools and matches approval rules by tool name", async () => {
    const { connection } = await connectMcpServer();
    const { assistant, server } = makeTestAssistant({
      server: { respond: respond("find") },
      prepareTurn: () => ({
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection,
            includeTool: ({ annotations }) =>
              annotations?.readOnlyHint === true,
            dataPolicy: { traceOutput: "omit" },
          },
        ],
      }),
      approvals: { requireApproval: ["find"] },
    });

    const sent = assistant.sendMessage("Find movies");
    await waitForSnapshot({
      assistant,
      predicate: ({ pendingApprovals }) => pendingApprovals.length > 0,
    });
    assistant.respondToApproval("call_1", { type: "approve" });
    await sent;

    expect(server.responseBodies()[0].tools).toEqual([
      expect.objectContaining({
        name: "find",
        policy: { trace_output: "omit" },
      }),
    ]);
  });
});
