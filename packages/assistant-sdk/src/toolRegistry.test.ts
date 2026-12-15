import { describe, expect, it, vi } from "vitest";
import type { McpConnection, McpToolInfo } from "./mcp.js";
import { LIST_TOOLS_TIMEOUT_MS, createToolRegistry } from "./toolRegistry.js";
import type { AssistantTool } from "./tools.js";

const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const signal = new AbortController().signal;
const hanging = (): Promise<never> => new Promise(() => undefined);

function connectionWith(
  tools: McpToolInfo[],
  overrides: Partial<McpConnection> = {}
): McpConnection {
  return {
    listTools: async () => tools,
    callTool: async () => ({}),
    ...overrides,
  };
}

const clientTool = (name: string): AssistantTool => ({
  name,
  description: `Runs ${name}.`,
  inputSchema: { type: "object" },
  strict: false,
  execute: async () => null,
});

describe("createToolRegistry", () => {
  it("asks the approval rule about every client and local MCP tool", async () => {
    const requireApproval = vi.fn(
      ({ annotations }: { annotations?: McpToolInfo["annotations"] }) =>
        annotations?.readOnlyHint !== true
    );

    const registry = await createToolRegistry({
      tools: [clientTool("navigate")],
      mcpServers: [
        {
          type: "client",
          name: "mongodb",
          connection: connectionWith([
            {
              name: "find",
              inputSchema: {},
              annotations: { readOnlyHint: true },
            },
            { name: "insert-many", inputSchema: {} },
          ]),
        },
      ],
      approvals: { requireApproval },
      logger,
      signal,
    });

    expect(registry.get("navigate")?.requiresApproval).toBe(true);
    expect(registry.get("find")?.requiresApproval).toBe(false);
    expect(registry.get("insert-many")?.requiresApproval).toBe(true);
    expect(requireApproval).toHaveBeenCalledWith({
      name: "find",
      source: "client-mcp",
      serverName: "mongodb",
      annotations: { readOnlyHint: true },
    });
  });

  it("skips a server whose tools cannot be listed", async () => {
    const registry = await createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "broken",
          connection: connectionWith([], {
            listTools: () => Promise.reject(new Error("Disconnected")),
          }),
        },
      ],
      logger,
      signal,
    });

    expect(registry.definitions).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "Skipping an MCP server whose tools could not be listed",
      { serverName: "broken", error: expect.any(Error) }
    );
  });

  it("applies a per-tool data policy to MCP tools", async () => {
    const registry = await createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "mongodb",
          connection: connectionWith([
            { name: "find", inputSchema: {} },
            { name: "insert-many", inputSchema: {} },
          ]),
          dataPolicy: ({ name }) =>
            name === "find" ? { traceOutput: "omit" } : undefined,
        },
      ],
      logger,
      signal,
    });

    expect(registry.definitions).toEqual([
      expect.objectContaining({
        name: "find",
        policy: { trace_output: "omit" },
      }),
      expect.not.objectContaining({ policy: expect.anything() }),
    ]);
  });

  it("skips MCP tools whose names the server reserves", async () => {
    const registry = await createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "web",
          connection: connectionWith([
            { name: "fetch_page", inputSchema: {} },
            { name: "skill", inputSchema: {} },
            { name: "search", inputSchema: {} },
          ]),
        },
      ],
      logger,
      signal,
    });

    expect(registry.definitions.map(({ name }) => name)).toEqual(["search"]);
    expect(logger.warn).toHaveBeenCalledWith(
      "Skipping an MCP tool whose name the server reserves",
      { serverName: "web", toolName: "fetch_page" }
    );
  });

  it("skips MCP tools whose names the model can't call", async () => {
    const registry = await createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "mongodb",
          connection: connectionWith([
            { name: "db.find", inputSchema: {} },
            { name: "a".repeat(65), inputSchema: {} },
            { name: "find", inputSchema: {} },
          ]),
        },
      ],
      logger,
      signal,
    });

    expect(registry.definitions.map(({ name }) => name)).toEqual(["find"]);
    expect(logger.warn).toHaveBeenCalledWith(
      "Skipping an MCP tool whose name the model can't call",
      { serverName: "mongodb", toolName: "db.find" }
    );
  });

  it("skips and stops a server that takes too long to list its tools", async () => {
    vi.useFakeTimers();
    try {
      let listSignal: AbortSignal | undefined;
      const listing = createToolRegistry({
        tools: [clientTool("navigate")],
        mcpServers: [
          {
            type: "client",
            name: "slow",
            connection: connectionWith([], {
              listTools: (options) => {
                listSignal = options?.signal;
                return hanging();
              },
            }),
          },
        ],
        logger,
        signal,
      });
      await vi.advanceTimersByTimeAsync(LIST_TOOLS_TIMEOUT_MS);

      expect((await listing).definitions.map(({ name }) => name)).toEqual([
        "navigate",
      ]);
      expect(listSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops listing tools when the turn stops", async () => {
    const controller = new AbortController();
    let listSignal: AbortSignal | undefined;
    const listing = createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "slow",
          connection: connectionWith([], {
            listTools: (options) => {
              listSignal = options?.signal;
              return hanging();
            },
          }),
        },
      ],
      logger,
      signal: controller.signal,
    });

    controller.abort();

    await expect(listing).rejects.toMatchObject({ code: "aborted" });
    expect(listSignal?.aborted).toBe(true);
  });

  it("requires approval for MCP tools that may be destructive when the client can't confirm", async () => {
    const registry = await createToolRegistry({
      mcpServers: [
        {
          type: "client",
          name: "mongodb",
          connection: connectionWith([
            { name: "unannotated", inputSchema: {} },
            {
              name: "find",
              inputSchema: {},
              annotations: { readOnlyHint: true },
            },
            {
              name: "create-index",
              inputSchema: {},
              annotations: { destructiveHint: false },
            },
          ]),
        },
      ],
      logger,
      signal,
    });

    expect(
      ["unannotated", "find", "create-index"].map(
        (name) => registry.get(name)?.requiresApproval
      )
    ).toEqual([true, false, false]);
  });

  it("rejects more tools than one request can send", async () => {
    const tools = Array.from({ length: 31 }, (_, index) => ({
      name: `tool_${index}`,
      inputSchema: {},
    }));

    await expect(
      createToolRegistry({
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection: connectionWith(tools),
          },
        ],
        logger,
        signal,
      })
    ).rejects.toMatchObject({
      code: "tool-limit",
      message: expect.stringContaining("at most 30 tools, but it has 31"),
    });
  });

  it("rejects two tools with the same name", async () => {
    await expect(
      createToolRegistry({
        tools: [clientTool("find")],
        mcpServers: [
          {
            type: "client",
            name: "mongodb",
            connection: connectionWith([{ name: "find", inputSchema: {} }]),
          },
        ],
        logger,
        signal,
      })
    ).rejects.toThrow('Two tools are named "find".');
  });

  it("rejects two MCP servers with the same name", async () => {
    const server = {
      type: "client" as const,
      name: "mongodb",
      connection: connectionWith([]),
    };

    await expect(
      createToolRegistry({ mcpServers: [server, server], logger, signal })
    ).rejects.toThrow('Two MCP servers are named "mongodb".');
  });
});
