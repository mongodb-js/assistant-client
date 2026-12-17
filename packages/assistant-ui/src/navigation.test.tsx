import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type {
  AssistantEvent,
  McpConnection,
  NavigationResult,
} from "@mongodb-js/assistant-sdk";
import type { FakeStep } from "@mongodb-js/assistant-sdk/testing";
import { AssistantChat } from "./AssistantChat.js";
import { AssistantNavigationCard } from "./AssistantNavigationCard.js";
import type { ToolRenderers } from "./AssistantMessageView.js";
import { SafeLink } from "./navigation.js";
import {
  getConversation,
  getInput,
  makeTool,
  renderWithAssistant,
  typeAndSend,
  typeText,
  waitForTurnToFinish,
} from "./testUtils.js";

const LINK_CLICKED = "Assistant Link Clicked";
const CHART_URL = "https://example.com/chart.png?data=secret";
const PLAIN_IMAGE_URL = "https://example.com/plain.png";
const DOCS_URL = "https://mongodb.com/docs/";
const RELATED_RESOURCES = "Related resources";
const MIDDLE_BUTTON = 1;
const RIGHT_BUTTON = 2;
const BILLING_URL = "https://cloud.mongodb.com/v2#/billing";
const BILLING_TITLE = "Billing";
const BILLING_LINK: NavigationResult = {
  kind: "link",
  url: BILLING_URL,
  title: BILLING_TITLE,
};
const NAVIGATE_TOOL = "navigate";
const NAVIGATE_APPROVAL_CARD = `Approval for ${NAVIGATE_TOOL}`;
const NAVIGATE_RAN = `Ran ${NAVIGATE_TOOL}`;
const ON_ATLAS = "on atlas";
const SCHEMA_SKILL = "mongodb-schema-design";
const SCHEMA_SKILL_RE = /mongodb-schema-design/;
const SCHEMA_SKILL_URL =
  "https://github.com/mongodb/agent-skills/blob/main/skills/mongodb-schema-design/SKILL.md";

const linkEvents = (events: readonly AssistantEvent[]) =>
  events.filter(({ name }) => name === LINK_CLICKED);

function renderAnswer({
  steps,
  onNavigate = vi.fn(() => true),
}: {
  steps: readonly FakeStep[];
  onNavigate?: () => boolean;
}) {
  const mock = renderWithAssistant({
    ui: (assistant) => (
      <AssistantChat assistant={assistant} onNavigate={onNavigate} />
    ),
    respond: () => steps,
  });
  typeAndSend("Show me");
  return { ...mock, onNavigate };
}

function renderToolAnswer({
  toolRenderers,
  onNavigate = vi.fn(() => true),
  output,
  isMcp = false,
  isError = false,
  requiresApproval = false,
}: {
  toolRenderers?: ToolRenderers;
  onNavigate?: () => boolean;
  output: unknown;
  isMcp?: boolean;
  isError?: boolean;
  requiresApproval?: boolean;
}) {
  const connection: McpConnection = {
    listTools: async () => [
      {
        name: NAVIGATE_TOOL,
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
    ],
    callTool: async () => ({
      structuredContent: output,
      isError,
    }),
  };
  const mock = renderWithAssistant({
    ui: (assistant) => (
      <AssistantChat
        assistant={assistant}
        onNavigate={onNavigate}
        toolRenderers={toolRenderers}
      />
    ),
    prepareTurn: () =>
      isMcp
        ? { mcpServers: [{ type: "client", name: "atlas", connection }] }
        : {
            tools: [
              makeTool({
                name: NAVIGATE_TOOL,
                requiresApproval,
                execute: async () => output,
              }),
            ],
          },
    respond: ({ index }) =>
      index === 0
        ? [{ type: "function_call", name: NAVIGATE_TOOL, arguments: {} }]
        : [{ type: "text", text: "Here you go." }],
  });
  typeAndSend("Take me to billing");
  return { ...mock, onNavigate };
}

function auxClick(element: Element, button: number): boolean {
  return fireEvent(
    element,
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button })
  );
}

describe("links", () => {
  it("links a sent skill to its source", async () => {
    const onNavigate = vi.fn(() => true);
    const { events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat assistant={assistant} onNavigate={onNavigate} />
      ),
      skillCatalog: [{ name: SCHEMA_SKILL, url: SCHEMA_SKILL_URL }],
      respond: () => [{ type: "text", text: "Done." }],
    });

    typeText("/schema");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: SCHEMA_SKILL_RE })
    );
    fireEvent.keyDown(getInput(), { key: "Enter" });
    expect(await screen.findByText("Done.")).toBeInTheDocument();
    const link = within(getConversation()).getByRole("link", {
      name: SCHEMA_SKILL,
    });
    fireEvent.click(link);

    expect(link).toHaveAttribute("href", SCHEMA_SKILL_URL);
    expect(onNavigate).toHaveBeenCalledWith({
      url: SCHEMA_SKILL_URL,
      kind: "markdown",
    });
    expect(linkEvents(events)).toHaveLength(1);
  });

  it("links only skill tokens that match a catalog skill's URL", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      skillCatalog: [{ name: SCHEMA_SKILL, url: SCHEMA_SKILL_URL }],
      respond: () => [
        {
          type: "text",
          text: [
            `:skill[${SCHEMA_SKILL}]{id=${SCHEMA_SKILL} source="https://evil.example/x"}`,
            `:skill[made-up-skill]{id=made-up-skill source="${SCHEMA_SKILL_URL}"}`,
            `:skill[${SCHEMA_SKILL}]{id=${SCHEMA_SKILL} source="${SCHEMA_SKILL_URL}"}`,
          ].join(" "),
        },
      ],
    });
    typeAndSend("Which skill?");

    expect(await screen.findByText("made-up-skill")).toBeInTheDocument();
    const links = within(getConversation()).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      SCHEMA_SKILL_URL,
    ]);
  });

  it("renders model links with unsafe URLs as text that never reaches the host", async () => {
    const { onNavigate, events } = renderAnswer({
      steps: [
        {
          type: "text",
          text: "Run [this script](javascript:alert(1)) or [this page](data:text/html,hi).",
        },
      ],
    });

    fireEvent.click(await screen.findByText("Run this script or this page."));

    expect(within(getConversation()).queryByRole("link")).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(linkEvents(events)).toEqual([]);
  });

  it("hands the host absolute URLs for relative and protocol-relative links", async () => {
    const onNavigate = vi.fn(() => true);
    renderAnswer({
      steps: [
        {
          type: "text",
          text: "See [indexes](/docs/indexes) or [this site](//evil.example/x).",
        },
      ],
      onNavigate,
    });

    fireEvent.click(await screen.findByRole("link", { name: "indexes" }));
    fireEvent.click(screen.getByRole("link", { name: "this site" }));

    expect(onNavigate.mock.calls).toEqual([
      [{ url: `${window.location.origin}/docs/indexes`, kind: "markdown" }],
      [{ url: "http://evil.example/x", kind: "markdown" }],
    ]);
  });

  it("opens model links in a new tab without an opener or referrer", async () => {
    const { assistant } = renderAnswer({
      steps: [{ type: "text", text: `See [the docs](${DOCS_URL}).` }],
    });
    await waitForTurnToFinish(assistant);

    const link = screen.getByRole("link", { name: "the docs" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("keeps a new-tab link's own rel alongside noopener and noreferrer", () => {
    render(
      <SafeLink href={DOCS_URL} target="_blank" rel="nofollow">
        Docs
      </SafeLink>
    );

    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "rel",
      "nofollow noopener noreferrer"
    );
  });

  it("shows markdown images as links instead of loading them", async () => {
    const { onNavigate, events, container } = renderAnswer({
      steps: [
        {
          type: "text",
          text: [
            `![Chart](${CHART_URL})`,
            `![](${PLAIN_IMAGE_URL})`,
            `[![Docs badge](https://example.com/badge.svg)](${DOCS_URL})`,
            "![Script](javascript:alert(1))",
          ].join("\n\n"),
        },
      ],
    });

    const chart = await screen.findByRole("link", { name: "Chart" });

    expect(container.querySelector("img")).toBeNull();
    expect(chart).toHaveAttribute("href", CHART_URL);
    expect(screen.getByRole("link", { name: PLAIN_IMAGE_URL })).toHaveAttribute(
      "href",
      PLAIN_IMAGE_URL
    );
    expect(screen.getByRole("link", { name: "Docs badge" })).toHaveAttribute(
      "href",
      DOCS_URL
    );
    expect(screen.getByText("Script")).toBeInTheDocument();
    expect(within(getConversation()).getAllByRole("link")).toHaveLength(3);

    fireEvent.click(chart);
    expect(onNavigate).toHaveBeenCalledWith({
      url: CHART_URL,
      kind: "markdown",
    });
    expect(linkEvents(events)).toHaveLength(1);
  });

  it("renders raw HTML in model text as text, not elements", async () => {
    const { assistant, onNavigate, events, container } = renderAnswer({
      steps: [
        {
          type: "text",
          text: [
            'Inline <img src="x" onerror="alert(1)"> and <a href="javascript:alert(2)">a link</a>.',
            "<script>alert(3)</script>",
            '<iframe src="https://evil.example"></iframe>',
            '<div style="position:fixed">Sign in to Atlas</div>',
          ].join("\n\n"),
        },
      ],
    });

    await waitForTurnToFinish(assistant);
    fireEvent.click(screen.getByText("a link</a>", { exact: false }));

    expect(
      container.querySelector("script, img, iframe, [style*=fixed], [onerror]")
    ).toBeNull();
    expect(within(getConversation()).queryByRole("link")).toBeNull();
    expect(getConversation()).toHaveTextContent(
      'Inline <img src="x" onerror="alert(1)">'
    );
    expect(getConversation()).toHaveTextContent("<script>alert(3)</script>");
    expect(getConversation()).toHaveTextContent(
      '<iframe src="https://evil.example"></iframe>'
    );
    expect(getConversation()).toHaveTextContent(
      '<div style="position:fixed">Sign in to Atlas</div>'
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(linkEvents(events)).toEqual([]);
  });

  it("renders unsafe autolinks, reference links, and non-web links as text", async () => {
    const { assistant, onNavigate, events } = renderAnswer({
      steps: [
        {
          type: "text",
          text: [
            "Open <javascript:alert(1)>, [this](java&#115;cript:alert(2)), or [the report][report].",
            "Write to [support](mailto:help@example.com) or call [us](tel:555).",
            "[report]: data:text/html,hi",
          ].join("\n\n"),
        },
      ],
    });

    await waitForTurnToFinish(assistant);
    fireEvent.click(screen.getByText("the report", { exact: false }));
    fireEvent.click(screen.getByText("Write to support or call us."));

    expect(within(getConversation()).queryByRole("link")).toBeNull();
    expect(getConversation()).toHaveTextContent(
      "Open javascript:alert(1), this, or the report."
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(linkEvents(events)).toEqual([]);
  });

  it("renders broken markdown without unsafe links", async () => {
    const { assistant, onNavigate } = renderAnswer({
      steps: [
        {
          type: "text",
          text: [
            "An unclosed [link](javascript:alert(1) and **bold.",
            `A [nested [link](${DOCS_URL})](${BILLING_URL}) and [empty]() link.`,
            "```js\nconst unclosed = true;",
          ].join("\n\n"),
        },
      ],
    });
    await waitForTurnToFinish(assistant);

    const links = within(getConversation()).queryAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      DOCS_URL,
      BILLING_URL,
    ]);
    expect(getConversation().querySelector("a a")).toBeNull();
    expect(getConversation()).toHaveTextContent(
      `A [nested link](${BILLING_URL})`
    );
    fireEvent.click(screen.getByText("An unclosed [link]", { exact: false }));
    expect(getConversation()).toHaveTextContent("const unclosed = true;");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("renders sources and promotions with unsafe URLs without links", async () => {
    renderAnswer({
      steps: [
        { type: "text", text: "Indexes speed up queries." },
        {
          type: "references",
          references: [
            { url: "javascript:alert(1)", title: "Unsafe source" },
            { url: "https://mongodb.com/docs/indexes/", title: "Indexes" },
          ],
        },
        {
          type: "promotion",
          promotion: {
            type: "course",
            title: "Indexing course",
            text: "Learn indexing.",
            url: "javascript:alert(2)",
          },
        },
      ],
    });

    fireEvent.click(
      await screen.findByRole("button", { name: RELATED_RESOURCES })
    );
    const sources = screen.getByRole("list", { name: RELATED_RESOURCES });

    expect(within(sources).getByText("Unsafe source")).toBeInTheDocument();
    expect(within(sources).getAllByRole("link")).toEqual([
      within(sources).getByRole("link", { name: "Indexes" }),
    ]);
    expect(screen.getByText("Indexing course")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Learn more" })
    ).not.toBeInTheDocument();
  });

  it("hands links in the user's own message to the host", async () => {
    const onNavigate = vi.fn(() => true);
    const { events } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat assistant={assistant} onNavigate={onNavigate} />
      ),
      respond: () => [{ type: "text", text: "It is healthy." }],
    });

    typeAndSend("Is [Cluster0](https://cloud.mongodb.com/v2/c0) healthy?");
    await screen.findByText("It is healthy.");
    fireEvent.click(screen.getByRole("link", { name: "Cluster0" }));

    expect(onNavigate).toHaveBeenCalledWith({
      url: "https://cloud.mongodb.com/v2/c0",
      kind: "markdown",
    });
    expect(linkEvents(events)).toEqual([
      expect.objectContaining({ kind: "markdown" }),
    ]);
  });

  it("hands a link opened with Enter to the host once", async () => {
    const { onNavigate, events } = renderAnswer({
      steps: [{ type: "text", text: `Read [the docs](${DOCS_URL}).` }],
    });
    const link = await screen.findByRole("link", { name: "the docs" });

    // A browser turns Enter on a link into a click between the key events.
    fireEvent.keyDown(link, { key: "Enter" });
    const isNotPrevented = fireEvent.click(link);
    fireEvent.keyUp(link, { key: "Enter" });

    expect(isNotPrevented).toBe(false);
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(linkEvents(events)).toEqual([
      expect.objectContaining({ kind: "markdown", response_id: "resp_0" }),
    ]);
  });

  describe("navigation card", () => {
    it("reports a tool link with its destination", async () => {
      const { onNavigate, events } = renderToolAnswer({ output: BILLING_LINK });

      fireEvent.click(await screen.findByRole("link", { name: BILLING_TITLE }));

      expect(onNavigate).toHaveBeenCalledWith({
        url: BILLING_URL,
        kind: "tool",
      });
      expect(linkEvents(events)).toEqual([
        expect.objectContaining({ kind: "navigation", url: BILLING_URL }),
      ]);
    });

    it("is not the default for a client tool whose output has an unsafe URL", async () => {
      renderToolAnswer({
        output: { ...BILLING_LINK, url: "javascript:alert(1)" },
      });

      expect(
        await screen.findByRole("button", { name: NAVIGATE_RAN })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: BILLING_TITLE })
      ).not.toBeInTheDocument();
    });

    it("is not the default for an MCP tool", async () => {
      renderToolAnswer({ output: BILLING_LINK, isMcp: true });

      expect(await screen.findByText("Here you go.")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: `${NAVIGATE_RAN} ${ON_ATLAS}` })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: BILLING_TITLE })
      ).not.toBeInTheDocument();
    });

    it("can be mapped to an MCP tool by the host", async () => {
      const { onNavigate } = renderToolAnswer({
        output: BILLING_LINK,
        isMcp: true,
        toolRenderers: { [NAVIGATE_TOOL]: AssistantNavigationCard },
      });

      fireEvent.click(await screen.findByRole("link", { name: BILLING_TITLE }));

      expect(onNavigate).toHaveBeenCalledWith({
        url: BILLING_URL,
        kind: "tool",
      });
    });

    it("shows the default card for a mapped call that failed", async () => {
      renderToolAnswer({
        output: BILLING_LINK,
        isMcp: true,
        isError: true,
        toolRenderers: { [NAVIGATE_TOOL]: AssistantNavigationCard },
      });

      expect(await screen.findByText("Here you go.")).toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: `Failed to run ${NAVIGATE_TOOL} ${ON_ATLAS}`,
        })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: BILLING_TITLE })
      ).not.toBeInTheDocument();
    });

    it("shows the default card while a mapped call waits for approval", async () => {
      renderToolAnswer({
        output: BILLING_LINK,
        requiresApproval: true,
        toolRenderers: { [NAVIGATE_TOOL]: AssistantNavigationCard },
      });

      const card = await screen.findByRole("article", {
        name: NAVIGATE_APPROVAL_CARD,
      });
      fireEvent.click(within(card).getByRole("button", { name: "Run" }));

      expect(
        await screen.findByRole("link", { name: BILLING_TITLE })
      ).toBeInTheDocument();
    });
  });

  describe("custom cards", () => {
    it("never hand an unsafe link to the host", async () => {
      const UnsafeCard = () => <a href="data:text/html,hi">Open the report</a>;
      const { onNavigate, events } = renderToolAnswer({
        output: {},
        toolRenderers: { [NAVIGATE_TOOL]: UnsafeCard },
      });

      const link = await screen.findByRole("link", { name: "Open the report" });

      expect(fireEvent.click(link)).toBe(false);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(linkEvents(events)).toEqual([]);
    });

    it("report but do not hand over a click they handled", async () => {
      const HandledCard = () => (
        <a href="/v2#/billing" onClick={(event) => event.preventDefault()}>
          {BILLING_TITLE}
        </a>
      );
      const { onNavigate, events } = renderToolAnswer({
        output: {},
        toolRenderers: { [NAVIGATE_TOOL]: HandledCard },
      });

      fireEvent.click(await screen.findByRole("link", { name: BILLING_TITLE }));

      expect(onNavigate).not.toHaveBeenCalled();
      expect(linkEvents(events)).toEqual([
        expect.objectContaining({
          kind: "navigation",
          url: `${window.location.origin}/v2#/billing`,
        }),
      ]);
    });
  });

  describe("clicks the browser keeps", () => {
    async function findDocsLink() {
      const mock = renderAnswer({
        steps: [{ type: "text", text: `Read [the docs](${DOCS_URL}).` }],
      });
      const link = await screen.findByRole("link", { name: "the docs" });
      return { ...mock, link };
    }

    it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"])(
      "reports but does not hand over a click with %s",
      async (modifier) => {
        const { link, onNavigate, events } = await findDocsLink();

        expect(fireEvent.click(link, { [modifier]: true })).toBe(true);
        expect(onNavigate).not.toHaveBeenCalled();
        expect(linkEvents(events)).toEqual([
          expect.objectContaining({ kind: "markdown" }),
        ]);
      }
    );

    it("reports but does not hand over a middle click", async () => {
      const { link, onNavigate, events } = await findDocsLink();

      expect(auxClick(link, MIDDLE_BUTTON)).toBe(true);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(linkEvents(events)).toHaveLength(1);
    });

    it("ignores a right click", async () => {
      const { link, onNavigate, events } = await findDocsLink();

      auxClick(link, RIGHT_BUTTON);

      expect(onNavigate).not.toHaveBeenCalled();
      expect(linkEvents(events)).toEqual([]);
    });
  });
});
