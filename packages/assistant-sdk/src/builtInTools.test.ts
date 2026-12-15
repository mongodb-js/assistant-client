import { describe, expect, it, vi } from "vitest";
import {
  createDescribeScreenTool,
  createNavigationTool,
  isNavigableUrl,
  isNavigationResult,
  type NavigationResult,
} from "./builtInTools.js";

const CONTEXT = {
  toolCallId: "call_1",
  threadId: "thread_1",
  signal: new AbortController().signal,
};

const DESTINATIONS = {
  billing: "Billing and invoices",
  clusters: "The list of clusters",
};

const UNSAFE_URL_MESSAGE = "Only http and https URLs can be opened.";

const BILLING_LINK: NavigationResult = {
  kind: "link",
  url: "https://cloud.mongodb.com/v2#/billing",
  title: "Billing",
  description: "Invoices and payment methods",
};

describe("createNavigationTool", () => {
  it("lets the model pick only the listed destinations", () => {
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => BILLING_LINK,
    });

    expect(tool).toMatchObject({
      name: "navigate",
      strict: true,
      inputSchema: {
        properties: {
          destination: { type: "string", enum: Object.keys(DESTINATIONS) },
        },
        required: ["destination"],
        additionalProperties: false,
      },
    });
    expect(tool.description).toContain("- billing: Billing and invoices");
    expect(tool.description).toContain("- clusters: The list of clusters");
  });

  it("takes a custom name", () => {
    const tool = createNavigationTool({
      name: "open_page",
      destinations: DESTINATIONS,
      resolve: async () => BILLING_LINK,
    });

    expect(tool.name).toBe("open_page");
  });

  it("needs a destination", () => {
    expect(() =>
      createNavigationTool({
        destinations: {},
        resolve: async () => BILLING_LINK,
      })
    ).toThrow("needs at least one destination");
  });

  it("returns the host's link for the picked destination", async () => {
    const resolve = vi.fn(async () => BILLING_LINK);
    const tool = createNavigationTool({ destinations: DESTINATIONS, resolve });

    const result = await tool.execute({ destination: "billing" }, CONTEXT);

    expect(result).toEqual(BILLING_LINK);
    expect(resolve).toHaveBeenCalledWith("billing");
  });

  it("returns choices as given", async () => {
    const choice: NavigationResult = {
      kind: "choice",
      prompt: "Which cluster?",
      options: [
        { id: "c0", label: "Cluster0", detail: "M10", url: "/v2/c0" },
        {
          id: "c1",
          label: "Analytics",
          url: "https://cloud.mongodb.com/v2/c1",
        },
      ],
    };
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => choice,
    });

    expect(await tool.execute({ destination: "clusters" }, CONTEXT)).toEqual(
      choice
    );
  });

  it("passes the host's error to the model", async () => {
    const error: NavigationResult = {
      kind: "error",
      reason: "The user cannot see billing.",
    };
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => error,
    });

    expect(await tool.execute({ destination: "billing" }, CONTEXT)).toEqual(
      error
    );
  });

  it.each([
    ['{"destination":"toString"}', 'Unknown destination "toString"'],
    ['{"destination":["billing"]}', 'Unknown destination "billing"'],
  ])(
    "answers an unknown destination without asking the host (%s)",
    async (input, reason) => {
      const resolve = vi.fn(async () => BILLING_LINK);
      const tool = createNavigationTool({
        destinations: DESTINATIONS,
        resolve,
      });

      // The model can ignore the schema.
      const result = await tool.execute(JSON.parse(input), CONTEXT);

      expect(result).toEqual({
        kind: "error",
        reason: `${reason}. Pick one of: billing, clusters.`,
      });
      expect(resolve).not.toHaveBeenCalled();
    }
  );

  it("accepts relative URLs", async () => {
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => ({
        kind: "link",
        url: "/v2#/billing",
        title: "Billing",
      }),
    });

    expect(
      await tool.execute({ destination: "billing" }, CONTEXT)
    ).toMatchObject({
      url: "/v2#/billing",
    });
  });

  it.each([
    ["javascript:alert(1)", UNSAFE_URL_MESSAGE],
    ["data:text/html,<p>hi</p>", UNSAFE_URL_MESSAGE],
    ["http://", '"http://" is not a valid URL.'],
  ])("fails the call when a link points to %s", async (url, message) => {
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => ({ kind: "link", url, title: "Billing" }),
    });

    await expect(
      tool.execute({ destination: "billing" }, CONTEXT)
    ).rejects.toThrow(message);
  });

  it("fails the call when a choice has an unsafe URL", async () => {
    const tool = createNavigationTool({
      destinations: DESTINATIONS,
      resolve: async () => ({
        kind: "choice",
        prompt: "Which cluster?",
        options: [
          { id: "ok", label: "Fine", url: "https://cloud.mongodb.com/v2" },
          { id: "bad", label: "Bad", url: "javascript:alert(1)" },
        ],
      }),
    });

    await expect(
      tool.execute({ destination: "clusters" }, CONTEXT)
    ).rejects.toThrow(UNSAFE_URL_MESSAGE);
  });
});

describe("isNavigationResult", () => {
  it.each([
    BILLING_LINK,
    {
      kind: "choice",
      prompt: "Which?",
      options: [{ id: "a", label: "A", url: "/a" }],
    },
    { kind: "error", reason: "No access." },
  ])("accepts %j", (value) => {
    expect(isNavigationResult(value)).toBe(true);
  });

  it.each([
    null,
    "link",
    { kind: "link", url: "https://x.test" },
    { kind: "link", url: "javascript:alert(1)", title: "Fix it" },
    { kind: "choice", prompt: "Which?", options: [] },
    { kind: "choice", prompt: "Which?", options: [{ id: "a" }] },
    { kind: "link", url: "/a", title: "A", description: { text: "A" } },
    {
      kind: "choice",
      prompt: "Which?",
      options: [{ id: "a", label: "A", url: "data:text/html,<p>hi</p>" }],
    },
    { kind: "other", reason: "No access." },
    [{ name: "Cluster0" }],
  ])("rejects %j", (value) => {
    expect(isNavigationResult(value)).toBe(false);
  });
});

describe("isNavigableUrl", () => {
  it.each([
    "https://www.mongodb.com/docs",
    "http://localhost:3000/a",
    "/v2#/billing",
    "billing",
  ])("accepts %s", (url) => {
    expect(isNavigableUrl(url)).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,<p>hi</p>",
    "vbscript:msgbox(1)",
    "http://",
  ])("rejects %s", (url) => {
    expect(isNavigableUrl(url)).toBe(false);
  });
});

describe("createDescribeScreenTool", () => {
  it("returns the host's description", async () => {
    const tool = createDescribeScreenTool({
      describe: async () => "The orders collection, 3 documents shown.",
    });

    expect(await tool.execute({}, CONTEXT)).toEqual({
      description: "The orders collection, 3 documents shown.",
    });
    expect(tool).toMatchObject({ name: "describe_screen", strict: true });
  });
});
