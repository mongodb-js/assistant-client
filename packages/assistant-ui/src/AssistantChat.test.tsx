import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createNavigationTool,
  type AssistantEvent,
  type McpConnection,
  type NavigationResult,
} from "@mongodb-js/assistant-sdk";
import {
  createMockAssistant,
  type FakeStep,
} from "@mongodb-js/assistant-sdk/testing";
import { AssistantChat } from "./AssistantChat.js";
import type { ToolCallRendererProps } from "./AssistantToolCallCard.js";
import { PENDING_APPROVALS_LABEL } from "./PendingApprovals.js";
import { CONVERSATION_FULL_MESSAGE } from "./constants.js";
import {
  getConversation,
  getInput,
  insertText,
  makeTool,
  renderWithAssistant,
  typeAndSend,
  typeText,
} from "./testUtils.js";

const SCHEMA_SKILL_RE = /mongodb-schema-design/;
const THOUGHT_RE = /Thought/;
const THOUGHT_FOR_RE = /^Thought for \d+s$/;
const FOLLOW_UP = "How do I create a search index?";
const RETRY = "Retry";
/** The server rejects a stored conversation's 51st user message. */
const STORED_MESSAGE_LIMIT = 50;
const FULL_RE = /conversation is full/;
const LEARN_MORE = "Learn more";
const PROMOTION_SHOWN = "Assistant Promotion Shown";
const CREATE_INDEX_APPROVAL_CARD = "Approval for create_index";
const CREATE_INDEX_RUNNING = "Running… create_index";
const CREATE_INDEX_RAN = "Ran create_index";
const CREATE_INDEX_FAILED = "Failed to run create_index";
const NAVIGATE_RAN = "Ran navigate";
const BILLING_URL = "https://cloud.mongodb.com/v2#/billing";
const TAKE_ME_TO_BILLING = "Take me to billing";
const DROP_COLLECTION = "drop_collection";
const ON_MONGODB = "on mongodb";
const ATLAS_SEARCH_DOCS_URL = "https://mongodb.com/docs/atlas/atlas-search/";

const names = (events: readonly AssistantEvent[]) =>
  events.map(({ name }) => name);

const PROMOTED_ANSWER: readonly FakeStep[] = [
  { type: "text", text: "Indexes speed up queries." },
  {
    type: "promotion",
    promotion: {
      type: "course",
      title: "Indexing course",
      text: "Learn indexing.",
      url: "https://learn.mongodb.com/indexing",
    },
  },
];

describe("AssistantChat", () => {
  it("sends a starter prompt and renders the answer with sources and follow-ups", async () => {
    const { server, events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          starterPrompts={[
            {
              id: "search",
              label: "What is Atlas Search?",
              prompt: "Explain Atlas Search in one sentence.",
            },
          ]}
        />
      ),
      respond: () => [
        { type: "text", text: "Atlas Search is **full-text** search." },
        {
          type: "references",
          references: [{ url: ATLAS_SEARCH_DOCS_URL, title: "Atlas Search" }],
        },
        { type: "suggested_prompts", prompts: [FOLLOW_UP] },
      ],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "What is Atlas Search?" })
    );

    expect(await screen.findByText("full-text")).toBeInTheDocument();
    expect(
      within(screen.getByRole("log")).getByText("What is Atlas Search?")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Related resources" }));
    fireEvent.click(screen.getByRole("link", { name: "Atlas Search" }));
    expect(
      within(
        screen.getByRole("group", { name: "Suggested follow-ups" })
      ).getByRole("button", { name: FOLLOW_UP })
    ).toBeInTheDocument();
    expect(server.responseBodies()[0].input).toEqual([
      { role: "user", content: "Explain Atlas Search in one sentence." },
    ]);
    expect(names(events)).toEqual([
      "Assistant Prompt Submitted",
      "Assistant Response Generated",
      "Assistant Link Clicked",
    ]);
    expect(events[0]).toMatchObject({
      source: "suggested",
      suggested_prompt_id: "search",
      user_input_length: "Explain Atlas Search in one sentence.".length,
    });
    expect(events.at(-1)).toMatchObject({
      kind: "source",
      url: ATLAS_SEARCH_DOCS_URL,
    });
  });

  it("keeps a stopped answer's text and ends its thinking", async () => {
    const { assistant } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [
        { type: "skill_call", skillName: "mongodb-query" },
        { type: "text", text: "Indexes speed up" },
        { type: "delay", ms: 10_000 },
      ],
    });

    void assistant.sendMessage("What is an index?");
    expect(await screen.findByText("Indexes speed up")).toBeInTheDocument();
    act(() => assistant.stop());

    expect(await screen.findByText("Response stopped.")).toBeInTheDocument();
    expect(screen.getByText("Indexes speed up")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: THOUGHT_RE })
    ).toBeInTheDocument();
  });

  it("shows the empty state", () => {
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          emptyState={{ title: "Ask about your data", description: "Beta" }}
          placeholder="Ask about this collection"
        />
      ),
      respond: () => [],
    });

    expect(screen.getByText("Ask about your data")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(getInput()).toHaveAttribute(
      "aria-placeholder",
      "Ask about this collection"
    );
  });

  it("shows the default empty state with labeled starter prompts", () => {
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          starterPrompts={[{ id: "index", label: "How do I create an index?" }]}
        />
      ),
      respond: () => [],
    });

    expect(screen.getByText("Hello! How can I help you?")).toBeInTheDocument();
    expect(
      screen.getByText(
        "I'm here to give expert guidance and recommendations for all things MongoDB."
      )
    ).toBeInTheDocument();
    const prompts = screen.getByRole("group", { name: "Suggested prompts" });
    expect(
      within(prompts).getByRole("button", { name: "How do I create an index?" })
    ).toBeInTheDocument();
  });

  it("hides the empty state description when the host passes null", () => {
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          emptyState={{ description: null }}
        />
      ),
      respond: () => [],
    });

    expect(screen.getByText("Hello! How can I help you?")).toBeInTheDocument();
    expect(screen.queryByText(/expert guidance/)).toBeNull();
  });

  it("links the disclaimer to the AI FAQ in a new tab", () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [],
    });

    const link = screen.getByRole("link", { name: "AI and data usage FAQ" });
    expect(link).toHaveAttribute(
      "href",
      "https://www.mongodb.com/docs/generative-ai-faq/"
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("hands the disclaimer link to the host without reporting it", () => {
    const onNavigate = vi.fn(() => true);
    const { events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat assistant={assistant} onNavigate={onNavigate} />
      ),
      respond: () => [],
    });

    const link = screen.getByRole("link", { name: "AI and data usage FAQ" });

    expect(fireEvent.click(link)).toBe(false);
    expect(onNavigate).toHaveBeenCalledWith({
      url: "https://www.mongodb.com/docs/generative-ai-faq/",
      kind: "disclaimer",
    });
    expect(names(events)).not.toContain("Assistant Link Clicked");
  });

  it("shows how long the assistant thought once it settles", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [
        { type: "skill_call", skillName: "mongodb-query" },
        { type: "text", text: "Use an index." },
      ],
    });

    typeAndSend("What is an index?");

    expect(
      await screen.findByRole("button", { name: THOUGHT_FOR_RE })
    ).toBeInTheDocument();
  });

  it("leaves time waiting for approval out of the thinking time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        prepareTurn: () => ({ tools: [makeTool({})] }),
        approvals: { requireApproval: ["create_index"] },
        respond: ({ index }) =>
          index === 0
            ? [
                { type: "skill_call", skillName: "mongodb-query" },
                { type: "function_call", name: "create_index", arguments: {} },
              ]
            : [{ type: "text", text: "Index created." }],
      });

      typeAndSend("Index orders by customer");
      const card = await screen.findByRole("article", {
        name: CREATE_INDEX_APPROVAL_CARD,
      });
      vi.advanceTimersByTime(60_000);
      fireEvent.click(await within(card).findByRole("button", { name: "Run" }));

      await screen.findByText("Index created.");
      expect(
        await screen.findByRole("button", { name: "Thought for 1s" })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [true, false],
    [false, true],
  ])(
    "lets the host handle navigation (handled: %s)",
    async (isHandled, isNotPrevented) => {
      const onNavigate = vi.fn(() => isHandled);
      const { events } = renderWithAssistant({
        ui: (assistant) => (
          <AssistantChat assistant={assistant} onNavigate={onNavigate} />
        ),
        respond: () => [
          {
            type: "text",
            text: "Open [the Data Explorer](https://cloud.mongodb.com/explorer).",
          },
        ],
      });

      typeAndSend("Where are my documents?");
      const link = await screen.findByRole("link", {
        name: "the Data Explorer",
      });

      expect(fireEvent.click(link)).toBe(isNotPrevented);
      expect(onNavigate).toHaveBeenCalledWith({
        url: "https://cloud.mongodb.com/explorer",
        kind: "markdown",
      });
      expect(events.at(-1)).toMatchObject({
        name: "Assistant Link Clicked",
        kind: "markdown",
        response_id: "resp_0",
      });
      expect(events.at(-1)).not.toHaveProperty("url");
    }
  );

  it("asks for approval before running a gated tool", async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({ tools: [makeTool({ execute })] }),
      approvals: { requireApproval: ["create_index"] },
      respond: ({ index }) =>
        index === 0
          ? [
              {
                type: "function_call",
                name: "create_index",
                arguments: { namespace: "shop.orders" },
              },
            ]
          : [{ type: "text", text: "Index created." }],
    });

    typeAndSend("Index orders by customer");
    const card = await screen.findByRole("article", {
      name: CREATE_INDEX_APPROVAL_CARD,
    });
    const progress = screen.getByRole("button", {
      name: "Awaiting approval… create_index",
    });
    expect(
      within(card).getByRole("heading", { name: "Run create_index?" })
    ).toBeInTheDocument();
    expect(within(card).getByText("Request")).toBeInTheDocument();
    expect(execute).not.toHaveBeenCalled();

    const toggle = within(card).getByRole("button", {
      name: "Details for create_index",
    });
    fireEvent.click(toggle);
    expect(within(card).queryByText("Request")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    fireEvent.click(within(card).getByRole("button", { name: "Run" }));

    expect(await screen.findByText("Index created.")).toBeInTheDocument();
    expect(execute).toHaveBeenCalledOnce();
    expect(card).not.toBeInTheDocument();
    expect(progress).toHaveAccessibleName(CREATE_INDEX_RAN);
    expect(progress).toHaveAttribute("aria-expanded", "false");
    expect(progress).toHaveFocus();
  });

  it("shows a running tool call in progress", async () => {
    let finish!: () => void;
    const isFinished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({
        tools: [
          makeTool({
            execute: async () => {
              await isFinished;
              return { ok: true };
            },
          }),
        ],
      }),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: "create_index", arguments: {} }]
          : [{ type: "text", text: "Index created." }],
    });

    typeAndSend("Create an index");

    expect(
      await screen.findByRole("button", { name: CREATE_INDEX_RUNNING })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: CREATE_INDEX_APPROVAL_CARD })
    ).not.toBeInTheDocument();
    finish();
    expect(
      await screen.findByRole("button", { name: CREATE_INDEX_RAN })
    ).toBeInTheDocument();
  });

  it("shows a rejected tool call as rejected", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({ tools: [makeTool({ requiresApproval: true })] }),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: "create_index", arguments: {} }]
          : [{ type: "text", text: "Okay, I won't." }],
    });

    typeAndSend("Create an index");
    const card = await screen.findByRole("article", {
      name: CREATE_INDEX_APPROVAL_CARD,
    });
    fireEvent.click(
      await within(card).findByRole("button", { name: "Reject" })
    );

    expect(await screen.findByText("Okay, I won't.")).toBeInTheDocument();
    expect(card).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Rejected create_index" })
    ).toBeInTheDocument();
  });

  it("shows a stopped tool call as cancelled", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({
        tools: [makeTool({ execute: () => new Promise(() => undefined) })],
      }),
      respond: () => [
        { type: "function_call", name: "create_index", arguments: {} },
      ],
    });

    typeAndSend("Create an index");
    const progress = await screen.findByRole("button", {
      name: CREATE_INDEX_RUNNING,
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(await screen.findByText("Response stopped.")).toBeInTheDocument();
    expect(progress).toHaveAccessibleName("Cancelled create_index");
  });

  it("uses custom tool renderers", async () => {
    const NavigateCard = ({ toolCall }: ToolCallRendererProps) => (
      <p>Opening {JSON.stringify(toolCall.input)}</p>
    );
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          toolRenderers={{ navigate: NavigateCard }}
        />
      ),
      prepareTurn: () => ({ tools: [makeTool({ name: "navigate" })] }),
      respond: ({ index }) =>
        index === 0
          ? [
              {
                type: "function_call",
                name: "navigate",
                arguments: { path: "/billing" },
              },
            ]
          : [{ type: "text", text: "Opened billing." }],
    });

    typeAndSend(TAKE_ME_TO_BILLING);

    expect(
      await screen.findByText('Opening {"path":"/billing"}')
    ).toBeInTheDocument();
    expect(await screen.findByText("Opened billing.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: NAVIGATE_RAN })
    ).not.toBeInTheDocument();
  });

  describe("navigation tool", () => {
    const NAVIGATION_DESTINATIONS = { billing: "Billing and invoices" };

    function renderNavigation({
      result,
      onNavigate,
    }: {
      result: NavigationResult;
      onNavigate?: () => boolean;
    }) {
      return renderWithAssistant({
        ui: (assistant) => (
          <AssistantChat assistant={assistant} onNavigate={onNavigate} />
        ),
        prepareTurn: () => ({
          tools: [
            createNavigationTool({
              destinations: NAVIGATION_DESTINATIONS,
              resolve: async () => result,
            }),
          ],
        }),
        respond: ({ index }) =>
          index === 0
            ? [
                {
                  type: "function_call",
                  name: "navigate",
                  arguments: { destination: "billing" },
                },
              ]
            : [{ type: "text", text: "Billing is one click away." }],
      });
    }

    it("offers the link without its description and reports its click to the host as a tool link", async () => {
      const onNavigate = vi.fn(() => true);
      const { events } = renderNavigation({
        onNavigate,
        result: {
          kind: "link",
          url: BILLING_URL,
          title: "Billing",
          description: "Invoices and payment methods",
        },
      });

      typeAndSend(TAKE_ME_TO_BILLING);
      const link = await screen.findByRole("link", { name: "Billing" });

      expect(
        screen.queryByText("Invoices and payment methods")
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: NAVIGATE_RAN })
      ).not.toBeInTheDocument();
      expect(fireEvent.click(link)).toBe(false);
      expect(onNavigate).toHaveBeenCalledWith({
        url: BILLING_URL,
        kind: "tool",
      });
      expect(events.at(-1)).toMatchObject({
        name: "Assistant Link Clicked",
        kind: "navigation",
        destination: "billing",
        url: BILLING_URL,
      });
    });

    it("lists the choices and reports a clicked choice", async () => {
      const { events } = renderNavigation({
        result: {
          kind: "choice",
          prompt: "Which cluster?",
          options: [
            {
              id: "c0",
              label: "Cluster0",
              detail: "M10",
              url: "https://cloud.mongodb.com/v2/c0",
            },
            { id: "c1", label: "Analytics", url: "/v2/c1" },
          ],
        },
      });

      typeAndSend("Open a cluster");
      const group = await screen.findByRole("group", {
        name: "Which cluster?",
      });

      expect(
        within(group).getByRole("link", { name: "Cluster0" })
      ).toHaveAttribute("href", "https://cloud.mongodb.com/v2/c0");
      expect(within(group).getByText("M10")).toBeInTheDocument();
      expect(
        within(group).getByRole("link", { name: "Analytics" })
      ).toHaveAttribute("href", "/v2/c1");

      fireEvent.click(within(group).getByRole("link", { name: "Analytics" }));
      expect(events.at(-1)).toMatchObject({
        name: "Assistant Link Clicked",
        kind: "navigation",
        destination: "billing",
        url: `${window.location.origin}/v2/c1`,
      });
    });

    it("keeps the default card when the host returns an error", async () => {
      renderNavigation({
        result: { kind: "error", reason: "The user cannot see billing." },
      });

      typeAndSend(TAKE_ME_TO_BILLING);
      expect(
        await screen.findByRole("button", { name: NAVIGATE_RAN })
      ).toBeInTheDocument();
      expect(within(getConversation()).queryByRole("link")).toBeNull();
    });
  });

  it("gives custom cards the message and a reject reason", async () => {
    type Meta = { connectionName: string };
    const SIGN_IN_FAILED = "Atlas sign-in failed. Do not retry.";
    const SignInCard = ({
      toolCall,
      message,
      onApprovalDecision,
    }: ToolCallRendererProps<Meta>) => (
      <div role="group" aria-label={`Sign in for ${toolCall.name}`}>
        <p>Connection: {message.metadata?.connectionName}</p>
        {toolCall.status === "pending-approval" ? (
          <button
            onClick={() =>
              onApprovalDecision({ type: "reject", reason: SIGN_IN_FAILED })
            }
          >
            Connect to Atlas
          </button>
        ) : (
          <p>Status: {toolCall.status}</p>
        )}
      </div>
    );
    const { server } = renderWithAssistant<Meta>({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          toolRenderers={{ "atlas-connection-error-debugger": SignInCard }}
        />
      ),
      prepareTurn: () => ({
        metadata: { connectionName: "Cluster0" },
        tools: [
          makeTool({
            name: "atlas-connection-error-debugger",
            requiresApproval: true,
          }),
        ],
      }),
      respond: ({ index }) =>
        index === 0
          ? [
              {
                type: "function_call",
                name: "atlas-connection-error-debugger",
                arguments: {},
              },
            ]
          : [{ type: "text", text: "Sign in to Atlas to check it." }],
    });

    typeAndSend("Why can't I connect?");
    const card = await screen.findByRole("group", {
      name: "Sign in for atlas-connection-error-debugger",
    });
    expect(within(card).getByText("Connection: Cluster0")).toBeInTheDocument();
    fireEvent.click(
      await within(card).findByRole("button", { name: "Connect to Atlas" })
    );

    expect(
      await screen.findByText("Sign in to Atlas to check it.")
    ).toBeInTheDocument();
    expect(within(card).getByText("Status: rejected")).toBeInTheDocument();
    expect(server.responseBodies()[1].input.at(-1)).toMatchObject({
      output: JSON.stringify({ error: SIGN_IN_FAILED }),
    });
  });

  it("gives a call named after an Object method the default card", async () => {
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          toolRenderers={{ navigate: () => <p>Custom</p> }}
        />
      ),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: "constructor", arguments: {} }]
          : [{ type: "text", text: "That tool is unavailable." }],
    });

    typeAndSend("Run it");

    expect(
      await screen.findByRole("button", { name: "Failed to run constructor" })
    ).toBeInTheDocument();
    expect(
      await screen.findByText("That tool is unavailable.")
    ).toBeInTheDocument();
  });

  it("expands a failed tool call and shows its error", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({
        tools: [
          makeTool({
            execute: async () => {
              throw new Error("Atlas is down");
            },
          }),
        ],
      }),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: "create_index", arguments: {} }]
          : [{ type: "text", text: "I could not create it." }],
    });

    typeAndSend("Create an index");
    expect(
      await screen.findByText("I could not create it.")
    ).toBeInTheDocument();

    expect(
      screen.getByRole("button", { name: CREATE_INDEX_FAILED })
    ).toHaveAttribute("aria-expanded", "true");
    const details = screen.getByRole("group", { name: CREATE_INDEX_FAILED });
    expect(within(details).getByText("Atlas is down")).toBeInTheDocument();
    expect(within(details).getByText("Request")).toBeInTheDocument();
  });

  it("describes an MCP call with its server and asks before it runs", async () => {
    const connection: McpConnection = {
      listTools: async () => [{ name: DROP_COLLECTION, inputSchema: {} }],
      callTool: async () => ({ structuredContent: { dropped: true } }),
    };
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({
        mcpServers: [{ type: "client", name: "mongodb", connection }],
      }),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: DROP_COLLECTION, arguments: {} }]
          : [{ type: "text", text: "Dropped." }],
    });

    typeAndSend("Drop the carts collection");
    const card = await screen.findByRole("article", {
      name: `Approval for ${DROP_COLLECTION}`,
    });
    expect(
      screen.getByRole("button", {
        name: `Awaiting approval… ${DROP_COLLECTION} ${ON_MONGODB}`,
      })
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("heading", {
        name: `Run ${DROP_COLLECTION} ${ON_MONGODB}?`,
      })
    ).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Run" }));

    expect(await screen.findByText("Dropped.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: `Ran ${DROP_COLLECTION} ${ON_MONGODB}`,
      })
    ).toBeInTheDocument();
  });

  it("forces skills picked from the / menu", async () => {
    const { server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      skillCatalog: [
        { name: "mongodb-schema-design", description: "Design schemas" },
        { name: "mongodb-query-optimizer", description: "Tune queries" },
      ],
      respond: () => [
        { type: "skill_call", skillName: "mongodb-schema-design" },
        { type: "text", text: "Embed the line items." },
      ],
    });

    typeText("/schema");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: SCHEMA_SKILL_RE })
    );
    insertText(" Review my orders schema");
    fireEvent.keyDown(getInput(), { key: "Enter" });

    expect(
      await screen.findByText("Embed the line items.")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: THOUGHT_RE }));
    expect(screen.getByText("Used mongodb-schema-design")).toBeInTheDocument();
    expect(server.responseBodies()[0].input).toEqual([
      {
        role: "user",
        content: "<skill>mongodb-schema-design</skill> Review my orders schema",
      },
    ]);
  });

  it.each([
    {
      name: "keeps the spacing of a message sent with a skill",
      typed: "/schema",
      typedAfterSkill: " Check  {  a: 1  }",
      content: "<skill>mongodb-schema-design</skill> Check  {  a: 1  }",
    },
    {
      name: "keeps the indentation after a leading skill",
      typed: "/schema",
      typedAfterSkill: "\n    db.orders.find()",
      content: "<skill>mongodb-schema-design</skill> \n    db.orders.find()",
    },
    {
      name: "keeps the indentation before a later skill",
      typed: "  db.orders.find() /schema",
      typedAfterSkill: undefined,
      content: "<skill>mongodb-schema-design</skill>   db.orders.find()",
    },
  ])("$name", async ({ typed, typedAfterSkill, content }) => {
    const { server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      skillCatalog: [
        { name: "mongodb-schema-design", description: "Design schemas" },
      ],
      respond: () => [{ type: "text", text: "Done." }],
    });

    typeText(typed);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: SCHEMA_SKILL_RE })
    );
    if (typedAfterSkill) insertText(typedAfterSkill);
    fireEvent.keyDown(getInput(), { key: "Enter" });

    expect(await screen.findByText("Done.")).toBeInTheDocument();
    expect(server.responseBodies()[0].input).toEqual([
      { role: "user", content },
    ]);
  });

  it("starts a new chat", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [{ type: "text", text: "Hello!" }],
    });

    typeAndSend("Hi");
    expect(await screen.findByText("Hello!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));

    await waitFor(() =>
      expect(screen.queryByText("Hello!")).not.toBeInTheDocument()
    );
    expect(screen.getByText("Hello! How can I help you?")).toBeInTheDocument();
  });

  it.each([
    [false, true],
    [true, false],
  ])(
    "asks the host before clearing the chat (confirmed: %s)",
    async (isConfirmed, isKept) => {
      const confirmClearChat = vi.fn(async () => isConfirmed);
      renderWithAssistant({
        ui: (assistant) => (
          <AssistantChat
            assistant={assistant}
            confirmClearChat={confirmClearChat}
          />
        ),
        respond: () => [{ type: "text", text: "Hello!" }],
      });

      typeAndSend("Hi");
      expect(await screen.findByText("Hello!")).toBeInTheDocument();
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Clear chat" }))
      );

      expect(confirmClearChat).toHaveBeenCalledOnce();
      expect(Boolean(screen.queryByText("Hello!"))).toBe(isKept);
    }
  );

  it("ignores a confirmation that settles after the chat was cleared", async () => {
    const confirmations: ((isConfirmed: boolean) => void)[] = [];
    const confirmClearChat = () =>
      new Promise<boolean>((resolve) => confirmations.push(resolve));
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          confirmClearChat={confirmClearChat}
        />
      ),
      respond: () => [{ type: "text", text: "Hello!" }],
    });
    typeAndSend("Hi");
    expect(await screen.findByText("Hello!")).toBeInTheDocument();
    const clearChat = screen.getByRole("button", { name: "Clear chat" });
    fireEvent.click(clearChat);
    fireEvent.click(clearChat);

    await act(async () => confirmations[0]?.(true));
    expect(screen.queryByText("Hello!")).toBeNull();
    typeAndSend("Hi again");
    expect(await screen.findByText("Hello!")).toBeInTheDocument();
    await act(async () => confirmations[1]?.(true));

    expect(screen.getByText("Hello!")).toBeInTheDocument();
  });

  it("toggles expanded through the host", () => {
    const onExpandedChange = vi.fn();
    const { events, rerender, assistant } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          expanded={false}
          onExpandedChange={onExpandedChange}
        />
      ),
      respond: () => [],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Full screen", pressed: false })
    );
    rerender(
      <AssistantChat
        assistant={assistant}
        expanded
        onExpandedChange={onExpandedChange}
      />
    );

    expect(onExpandedChange).toHaveBeenCalledWith(true);
    expect(
      screen.getByRole("region", { name: "MongoDB Assistant" })
    ).toHaveAttribute("data-expanded", "true");
    expect(
      screen.getByRole("button", { name: "Full screen", pressed: true })
    ).toBeVisible();
    expect(events).toEqual([
      expect.objectContaining({
        name: "Assistant Fullscreen Toggled",
        expanded: true,
      }),
    ]);
  });

  it.each([
    [false, "Enter full screen"],
    [true, "Exit full screen"],
  ])(
    "labels the full screen toggle with a tooltip (expanded: %s)",
    async (expanded, tooltip) => {
      renderWithAssistant({
        ui: (assistant) => (
          <AssistantChat
            assistant={assistant}
            expanded={expanded}
            onExpandedChange={vi.fn()}
          />
        ),
        respond: () => [],
      });

      act(() => screen.getByRole("button", { name: "Full screen" }).focus());

      expect(await screen.findByRole("tooltip")).toHaveTextContent(tooltip);
    }
  );

  it("tracks expanded itself when the host leaves it out", () => {
    const onExpandedChange = vi.fn();
    const { events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          onExpandedChange={onExpandedChange}
        />
      ),
      respond: () => [],
    });

    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));

    expect(onExpandedChange.mock.calls).toEqual([[true], [false]]);
    expect(
      events.map((event) =>
        event.name === "Assistant Fullscreen Toggled" ? event.expanded : null
      )
    ).toEqual([true, false]);
  });

  it("hides the expand toggle without onExpandedChange", () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} expanded />,
      respond: () => [],
    });

    expect(
      screen.queryByRole("button", { name: "Full screen" })
    ).not.toBeInTheDocument();
  });

  it("reports promotions shown and clicked", async () => {
    const { events } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => PROMOTED_ANSWER,
    });

    typeAndSend("What is an index?");
    const link = await screen.findByRole("link", { name: LEARN_MORE });
    fireEvent.click(link);

    const promotionEvents = events.filter(({ name }) =>
      name.startsWith("Assistant Promotion")
    );
    expect(promotionEvents).toEqual([
      expect.objectContaining({
        name: PROMOTION_SHOWN,
        promotion_id: "course:Indexing course",
        promotion_type: "course",
        response_id: "resp_0",
      }),
      expect.objectContaining({
        name: "Assistant Promotion Clicked",
        response_id: "resp_0",
      }),
    ]);
  });

  it("reports a promotion click before the host navigates and resets", async () => {
    const { events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          onNavigate={() => {
            assistant.newConversation();
            return true;
          }}
        />
      ),
      respond: () => PROMOTED_ANSWER,
    });

    typeAndSend("What is an index?");
    fireEvent.click(await screen.findByRole("link", { name: LEARN_MORE }));

    expect(events).toContainEqual(
      expect.objectContaining({
        name: "Assistant Promotion Clicked",
        response_id: "resp_0",
      })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: LEARN_MORE })
      ).not.toBeInTheDocument()
    );
  });

  it("reports a middle click on a promotion", async () => {
    const { events } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => PROMOTED_ANSWER,
    });

    typeAndSend("What is an index?");
    const link = await screen.findByRole("link", { name: LEARN_MORE });
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 1 }));

    expect(names(events)).toContain("Assistant Promotion Clicked");
  });

  it("reports a promotion as shown once per message, across remounts", async () => {
    const { events, assistant, unmount } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => PROMOTED_ANSWER,
    });
    const shownCount = () =>
      events.filter(({ name }) => name === PROMOTION_SHOWN).length;

    typeAndSend("What is an index?");
    await screen.findByRole("link", { name: LEARN_MORE });
    unmount();
    render(<AssistantChat assistant={assistant} />);
    await screen.findByRole("link", { name: LEARN_MORE });
    expect(shownCount()).toBe(1);

    typeAndSend("And a compound index?");
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: LEARN_MORE })).toHaveLength(2)
    );
    expect(shownCount()).toBe(2);
  });

  it("shows promotions and verified answers in the message footer", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [
        ...PROMOTED_ANSWER,
        { type: "verified_answer", id: "va_1" },
      ],
    });

    typeAndSend("What is an index?");

    const verified = await screen.findByText("Verified by MongoDB staff.");
    const footer = verified.closest("footer");
    if (!footer) throw new Error("The verified answer is not in the footer.");
    expect(within(footer).getByText("Indexing course")).toBeInTheDocument();
  });

  describe("copy", () => {
    const ANSWER = "Indexes speed up queries.";
    const COPY_MESSAGE = "Copy message";
    const ITEM_COPIED = "Assistant Item Copied";

    async function copyAnswer(writeText: (text: string) => Promise<void>) {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });
      const mock = renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => [{ type: "text", text: ANSWER }],
      });
      typeAndSend("What is an index?");
      const copyButton = await screen.findByRole("button", {
        name: COPY_MESSAGE,
      });
      await act(async () => fireEvent.click(copyButton));
      return mock;
    }

    afterEach(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });

    it("copies a message and reports it", async () => {
      const writeText = vi.fn(async () => undefined);

      const { events } = await copyAnswer(writeText);

      expect(await screen.findByRole("tooltip")).toHaveTextContent("Copied!");
      expect(writeText).toHaveBeenCalledWith(ANSWER);
      expect(events.at(-1)).toMatchObject({
        name: ITEM_COPIED,
        item_copied: "message",
        response_id: "resp_0",
      });
    });

    it("copies a code block and reports it", async () => {
      const CODE = "db.orders.createIndex({ customerId: 1 })";
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });
      const { events } = renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => [
          { type: "text", text: `Run:\n\n\`\`\`js\n${CODE}\n\`\`\`` },
        ],
      });

      typeAndSend("How do I create an index?");
      const copyButton = await screen.findByRole("button", {
        name: "Copy code",
      });
      await act(async () => fireEvent.click(copyButton));

      expect(writeText).toHaveBeenCalledWith(CODE);
      expect(events.at(-1)).toMatchObject({
        name: ITEM_COPIED,
        item_copied: "code",
        response_id: "resp_0",
      });
    });

    it("reports nothing when the clipboard refuses the copy", async () => {
      const writeText = vi.fn(async () => {
        throw new Error("Clipboard access denied");
      });

      const { events } = await copyAnswer(writeText);

      await waitFor(() => expect(writeText).toHaveBeenCalled());
      expect(
        screen.getByRole("button", { name: COPY_MESSAGE })
      ).toBeInTheDocument();
      expect(events.map(({ name }) => name)).not.toContain(ITEM_COPIED);
    });
  });

  it("does not re-render earlier messages while an answer streams", async () => {
    const STREAMED_TEXT = "This answer streams in many small pieces.";
    const renderCounts = new Map<string, number>();
    const ProbeCard = ({ toolCall }: ToolCallRendererProps) => {
      renderCounts.set(toolCall.id, (renderCounts.get(toolCall.id) ?? 0) + 1);
      return <p>Probed</p>;
    };
    let commits = 0;
    renderWithAssistant({
      ui: (assistant) => (
        <Profiler id="chat" onRender={() => void commits++}>
          <AssistantChat
            assistant={assistant}
            toolRenderers={{ probe: ProbeCard }}
          />
        </Profiler>
      ),
      prepareTurn: () => ({ tools: [makeTool({ name: "probe" })] }),
      respond: ({ index }) => {
        if (index === 0) {
          return [{ type: "function_call", name: "probe", arguments: {} }];
        }
        if (index === 1) return [{ type: "text", text: "Probe finished." }];
        if (index === 2) return [{ type: "text", text: "Second answer." }];
        return [{ type: "text", text: STREAMED_TEXT, chunkSize: 2 }];
      },
    });

    typeAndSend("Run the probe");
    await screen.findByText("Probe finished.");
    typeAndSend("Answer briefly");
    await screen.findByText("Second answer.");
    const [probeCallId] = renderCounts.keys();
    const probeRenders = renderCounts.get(probeCallId);
    const commitsBefore = commits;
    typeAndSend("Answer at length");
    await screen.findByText(STREAMED_TEXT);

    expect(commits - commitsBefore).toBeGreaterThan(STREAMED_TEXT.length / 4);
    expect(renderCounts.get(probeCallId)).toBe(probeRenders);
  });

  describe("bulk approvals", () => {
    function renderDrops(collections: readonly string[]) {
      const runs: unknown[] = [];
      renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        prepareTurn: () => ({
          tools: [
            makeTool({
              name: DROP_COLLECTION,
              requiresApproval: true,
              execute: async (input) => runs.push(input),
            }),
          ],
        }),
        respond: ({ index }) =>
          index === 0
            ? collections.map((name) => ({
                type: "function_call" as const,
                name: DROP_COLLECTION,
                arguments: { name },
              }))
            : [{ type: "text", text: "Done with the collections." }],
      });
      typeAndSend("Drop them");
      return { runs };
    }

    it.each([
      ["Approve all", [{ name: "logs" }, { name: "events" }]],
      ["Reject all", []],
    ])(
      "decides several pending calls with %s",
      async (button, expectedRuns) => {
        const { runs } = renderDrops(["logs", "events"]);

        const approvals = await screen.findByRole("region", {
          name: PENDING_APPROVALS_LABEL,
        });
        expect(approvals).toHaveTextContent(
          `2 actions need your approval: ${DROP_COLLECTION}, ${DROP_COLLECTION}`
        );
        fireEvent.click(
          within(approvals).getByRole("button", { name: button })
        );

        expect(
          await screen.findByText("Done with the collections.")
        ).toBeInTheDocument();
        expect(runs).toEqual(expectedRuns);
      }
    );

    it("leaves calls with a custom card out of the bulk decision", async () => {
      const execute = vi.fn(async () => ({ ok: true }));
      renderWithAssistant({
        ui: (assistant) => (
          <AssistantChat
            assistant={assistant}
            toolRenderers={{ create_index: () => <p>Sign in to run</p> }}
          />
        ),
        prepareTurn: () => ({
          tools: [
            makeTool({ requiresApproval: true, execute }),
            makeTool({ name: DROP_COLLECTION, requiresApproval: true }),
          ],
        }),
        respond: () => [
          { type: "function_call", name: "create_index", arguments: {} },
          { type: "function_call", name: DROP_COLLECTION, arguments: {} },
        ],
      });
      typeAndSend("Index and drop");

      expect(await screen.findByText("Sign in to run")).toBeInTheDocument();
      expect(
        screen.queryByRole("region", { name: PENDING_APPROVALS_LABEL })
      ).not.toBeInTheDocument();
      expect(execute).not.toHaveBeenCalled();
    });

    it("leaves a single pending call to its own card", async () => {
      renderDrops(["logs"]);

      expect(
        await screen.findByRole("button", { name: "Run" })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("region", { name: PENDING_APPROVALS_LABEL })
      ).not.toBeInTheDocument();
    });
  });

  it("shows failures and retries", async () => {
    const { server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: ({ index }) =>
        index === 0
          ? { status: 500, body: { error: { message: "Service unavailable" } } }
          : [{ type: "text", text: "Back online." }],
    });

    typeAndSend("Hello");
    const retry = await screen.findByRole("button", { name: RETRY });
    expect(screen.getByText("Something went wrong.")).toBeInTheDocument();
    expect(screen.queryByText("Service unavailable")).not.toBeInTheDocument();
    const failedRequest = server.requests.find(
      ({ path }) => path === "/responses"
    );
    expect(
      screen.getByText(
        `Error ID: ${failedRequest?.headers.get("X-Client-Request-Id")}`
      )
    ).toBeInTheDocument();
    fireEvent.click(retry);

    expect(await screen.findByText("Back online.")).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong.")).not.toBeInTheDocument();
  });

  it("keeps an earlier failure's message after the next answer", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: ({ index }) =>
        index === 0
          ? { status: 401, body: { error: { message: "Unauthorized" } } }
          : [{ type: "text", text: "Signed in now." }],
    });
    const SESSION_EXPIRED = "Your session expired. Sign in again.";

    typeAndSend("Hello");
    expect(await screen.findByText(SESSION_EXPIRED)).toBeInTheDocument();
    typeAndSend("Hello again");

    expect(await screen.findByText("Signed in now.")).toBeInTheDocument();
    expect(screen.getByText(SESSION_EXPIRED)).toBeInTheDocument();
  });

  it("disables the composer when the conversation is full", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      privacy: { store: true },
      respond: () => ({
        status: 400,
        body: {
          error: {
            message:
              "Too many messages. You cannot send more than 50 messages in this conversation.",
          },
        },
      }),
    });

    typeAndSend("Hello");

    expect(
      await screen.findByText(CONVERSATION_FULL_MESSAGE)
    ).toBeInTheDocument();
    expect(getInput()).toHaveAttribute("aria-disabled", "true");
    expect(screen.getAllByText(FULL_RE)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: RETRY })
    ).not.toBeInTheDocument();
  });

  it("hides follow-ups once the conversation is full", async () => {
    const { assistant } = createMockAssistant({
      privacy: { store: true },
      respond: () => [
        { type: "text", text: "Ok" },
        { type: "suggested_prompts", prompts: [FOLLOW_UP] },
      ],
    });
    for (let sent = 0; sent < STORED_MESSAGE_LIMIT - 1; sent++) {
      await assistant.sendMessage(`Question ${sent}`);
    }

    render(<AssistantChat assistant={assistant} />);
    expect(screen.getByRole("button", { name: FOLLOW_UP })).toBeInTheDocument();

    await act(() => assistant.sendMessage("Last question"));

    expect(getInput()).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("button", { name: FOLLOW_UP })
    ).not.toBeInTheDocument();
  });

  it.each([false, true])(
    "keeps Stop enabled for the turn that fills the conversation (approval: %s)",
    async (requiresApproval) => {
      /**
       Builds the 49-message prefix headlessly, with no component mounted,
       instead of rendering <AssistantChat> for every one of those turns.
       The 49 sendMessage() calls are still real (the fake server enforces
       the same linear previous_response_id chaining the real backend
       does, so this can't be shortcut with exportState()/initialState
       from a separately-built conversation), but skipping 49 React
       renders cuts this test from ~5-6s to well under 1s. See EAI-2758.
       */
      const { assistant } = createMockAssistant({
        privacy: { store: true },
        prepareTurn: () => ({
          tools: [
            {
              name: "list_clusters",
              description: "Lists clusters.",
              inputSchema: { type: "object" },
              strict: false,
              requiresApproval,
              execute: () => new Promise(() => undefined),
            },
          ],
        }),
        respond: ({ index }) =>
          index < STORED_MESSAGE_LIMIT - 1
            ? [{ type: "text", text: "Ok" }]
            : [{ type: "function_call", name: "list_clusters", arguments: {} }],
      });
      for (let sent = 0; sent < STORED_MESSAGE_LIMIT - 1; sent++) {
        await assistant.sendMessage(`Question ${sent}`);
      }

      render(<AssistantChat assistant={assistant} />);

      typeAndSend("List my clusters");
      await screen.findByText(CONVERSATION_FULL_MESSAGE);
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

      expect(await screen.findByText("Response stopped.")).toBeInTheDocument();
    }
  );

  it("sends a follow-up as a follow-up", async () => {
    const { events } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: ({ index }) =>
        index === 0
          ? [
              { type: "text", text: "Atlas Search is full-text search." },
              { type: "suggested_prompts", prompts: [FOLLOW_UP] },
            ]
          : [{ type: "text", text: "Use the Search tab." }],
    });

    typeAndSend("What is Atlas Search?");
    fireEvent.click(await screen.findByRole("button", { name: FOLLOW_UP }));

    expect(await screen.findByText("Use the Search tab.")).toBeInTheDocument();
    expect(
      events.filter(({ name }) => name === "Assistant Prompt Submitted").at(-1)
    ).toMatchObject({ source: "follow-up" });
  });

  it("stops a streaming answer", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [
        { type: "text", text: "Indexes" },
        { type: "delay", ms: 10_000 },
      ],
    });

    typeAndSend("What is an index?");
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

    expect(await screen.findByText("Response stopped.")).toBeInTheDocument();
  });

  it("retries a stopped answer", async () => {
    const { server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: ({ index }) =>
        index === 0
          ? [
              { type: "text", text: "Indexes" },
              { type: "delay", ms: 10_000 },
            ]
          : [{ type: "text", text: "Indexes speed up queries." }],
    });

    typeAndSend("What is an index?");
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    fireEvent.click(await screen.findByRole("button", { name: RETRY }));

    expect(
      await screen.findByText("Indexes speed up queries.")
    ).toBeInTheDocument();
    expect(server.responseBodies()).toHaveLength(2);
  });

  it("retries the latest answer from its actions", async () => {
    const { server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: ({ index }) => [{ type: "text", text: `Answer ${index}` }],
    });

    typeAndSend("Hello");
    expect(await screen.findByText("Answer 0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: RETRY }));

    expect(await screen.findByText("Answer 1")).toBeInTheDocument();
    expect(screen.queryByText("Answer 0")).not.toBeInTheDocument();
    expect(server.responseBodies()).toHaveLength(2);
  });

  it("hides Retry while the next message prepares", async () => {
    let isPreparing = false;
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () =>
        isPreparing ? new Promise<never>(() => undefined) : {},
      respond: () => [{ type: "text", text: "Answer" }],
    });

    typeAndSend("Hello");
    expect(await screen.findByText("Answer")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RETRY })).toBeInTheDocument();
    isPreparing = true;
    typeAndSend("Next");

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: RETRY })
      ).not.toBeInTheDocument()
    );
  });

  it.each([
    [401, "Your session expired. Sign in again.", false],
    [429, "Too many requests. Try again in a moment.", true],
  ])(
    "explains an HTTP %i and offers Retry only when it can help",
    async (status, message, isRetryable) => {
      renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => ({ status, body: { error: "Failed" } }),
      });

      typeAndSend("Hello");

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(Boolean(screen.queryByRole("button", { name: RETRY }))).toBe(
        isRetryable
      );
    }
  );

  it("shows the host's banner above the conversation", () => {
    renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          banner={<p>You are not signed in to Atlas.</p>}
        />
      ),
      respond: () => [{ type: "text", text: "Ok" }],
    });

    const banner = screen.getByText("You are not signed in to Atlas.");
    expect(banner).toBeInTheDocument();
    expect(banner.closest("[role=status], [aria-live]")).toBeNull();
  });

  it.each([
    ["Send", "Sent", 1],
    ["Don't send", "Not sent", 0],
  ])(
    "asks before sending a message that needs confirmation (%s)",
    async (button, label, requestCount) => {
      const { assistant, server } = renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => [{ type: "text", text: "This plan uses an index." }],
      });

      const sent = assistant.sendMessage({
        text: "Interpret this explain plan: {...}",
        displayText: "Interpret this explain plan",
        confirmation: { message: "Explain plan metadata may be used." },
      });
      const card = await screen.findByRole("article", {
        name: "Confirm sending this message",
      });
      expect(
        within(card).getByText("Explain plan metadata may be used.")
      ).toBeInTheDocument();
      fireEvent.click(within(card).getByRole("button", { name: button }));
      await act(() => sent);

      expect(await within(card).findByText(label)).toBeInTheDocument();
      expect(server.responseBodies()).toHaveLength(requestCount);
    }
  );
});
