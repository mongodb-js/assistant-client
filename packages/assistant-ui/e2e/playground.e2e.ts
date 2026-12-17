import { expect, test, type Locator, type Page } from "@playwright/test";

const INPUT_NAME = "Message MongoDB Assistant";
const ASSISTANT_REGION = "MongoDB Assistant";
const ASSISTANT_DIALOG = "Assistant";
const CONVERSATION_LOG = "Conversation";
const DARK_BACKGROUND = "rgb(0, 30, 43)";
const INDEX_QUESTION = "How do I create an index?";
const QUERY_PLANNER_TEXT = "to confirm the query planner";
const RELATED_RESOURCES = "Related resources";
const SOMETHING_WENT_WRONG = "Something went wrong.";
const REJECT_REQUESTS = "Reject requests";
/** Longer than the playground's scripted search. */
const SEARCH_WAIT_MS = 10_000;
const CONNECTION_ERROR_BUTTON = "Simulate a connection error";
const DEBUGGER_CARD = "Tool call: atlas-connection-error-debugger";
const DRAFT = "Half-written question";
const SCHEMA_SKILL_RE = /mongodb-schema-design/;
const SCHEMA_SKILL_DESCRIPTION = "Model data for your access patterns";
/** Pixels a tooltip may sit from its row, for subpixel layout. */
const TOOLTIP_ALIGN_TOLERANCE = 1;
/** Via's stylesheet loads its fonts from this CDN, which sandboxes may block. */
const VIA_FONT_HOST = "https://d2va9gm4j17fy9.cloudfront.net/";
/** How long to watch for a new tab that should not open. */
const POPUP_WAIT_MS = 1000;
const IN_APP_NAVIGATION =
  "Handled in-app navigation: markdown: https://cloud.mongodb.com/v2#/performance-advisor";

let errors: string[] = [];

/** Collects page and console errors, except font downloads, to fail the test. */
function watchErrors(page: Page): string[] {
  const seen: string[] = [];
  page.on("pageerror", (error) => seen.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.location().url.startsWith(VIA_FONT_HOST)) return;
    seen.push(message.text());
  });
  return seen;
}

const getInput = (page: Page) =>
  page.getByRole("textbox", { name: INPUT_NAME });

async function ask(page: Page, text: string) {
  const input = getInput(page);
  await input.fill(text);
  await input.press("Enter");
}

/** Via's switch track covers its input, so press the label like a user. */
const toggleSwitch = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).click();

const getConversation = (page: Page) =>
  page.getByRole("log", { name: CONVERSATION_LOG });

test.beforeEach(async ({ page }) => {
  errors = watchErrors(page);
  await page.goto("/");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("streams an answer with resources and follow-ups", async ({ page }) => {
  await page.getByRole("button", { name: INDEX_QUESTION }).click();

  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible();
  await page.getByRole("button", { name: RELATED_RESOURCES }).click();
  await expect(page.getByRole("link", { name: "Indexes" })).toBeVisible();
  await expect(page.getByText("MongoDB Indexing course")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "How do compound indexes work?" })
  ).toBeVisible();
});

test.describe("in-app links", () => {
  for (const [method, open] of [
    ["click", (link: Locator) => link.click()],
    ["Enter", (link: Locator) => link.press("Enter")],
  ] as const) {
    test(`hands one opened by ${method} to the host`, async ({ page }) => {
      await ask(page, INDEX_QUESTION);
      const link = page.getByRole("link", { name: "Performance Advisor" });
      await expect(link).toBeVisible();
      let popups = 0;
      page.on("popup", () => popups++);

      await open(link);

      await expect(page.getByText(IN_APP_NAVIGATION)).toBeVisible();
      await page.waitForTimeout(POPUP_WAIT_MS);
      expect(popups).toBe(0);
    });
  }
});

test("asks before running an MCP server's destructive tool", async ({
  page,
}) => {
  await ask(page, "Drop the carts collection");

  const card = page.getByRole("article", {
    name: "Approval for drop-collection",
  });
  await expect(
    card.getByRole("heading", { name: "Run drop-collection on mongodb?" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Awaiting approval… drop-collection on mongodb",
    })
  ).toBeVisible();
  await card.getByRole("button", { name: "Run" }).click();

  await expect(page.getByText("Done. Let me know")).toBeVisible();
  await expect(card).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Ran drop-collection on mongodb" })
  ).toBeVisible();
});

test("offers a page through the navigation tool", async ({ page }) => {
  await ask(page, "Take me to billing");

  const link = page.getByRole("link", { name: "Billing" });
  await expect(page.getByText("Billing is one click away")).toBeVisible();
  await expect(page.getByText("Invoices and payment methods")).toBeHidden();
  await link.click();

  await expect(
    page.getByText(
      "Handled in-app navigation: tool: https://cloud.mongodb.com/v2#/billing"
    )
  ).toBeVisible();
});

test("connects to Atlas from the tool card, then runs it", async ({ page }) => {
  await page.getByRole("button", { name: CONNECTION_ERROR_BUTTON }).click();

  await expect(
    getConversation(page).getByText(
      "Diagnose the connection error for Cluster0"
    )
  ).toBeVisible();
  const card = page.getByRole("article", { name: DEBUGGER_CARD });
  await expect(
    card.getByText("Connect with Atlas to check the connection?")
  ).toBeVisible();
  await expect(card.getByText("Cluster0", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Connect to Atlas" }).click();

  await expect(
    page.getByText("your IP address isn't on its access list")
  ).toBeVisible();
  await expect(card.getByText("Check the connection in Atlas")).toBeVisible();
});

test("tells the model when the user skips Atlas sign-in", async ({ page }) => {
  await page.getByRole("button", { name: CONNECTION_ERROR_BUTTON }).click();

  const card = page.getByRole("article", { name: DEBUGGER_CARD });
  await card.getByRole("button", { name: "Skip" }).click();

  await expect(page.getByText("Connect to Atlas later")).toBeVisible();
});

test("runs a skill picked from the / menu", async ({ page }) => {
  const input = getInput(page);
  await input.fill("/sch");
  await page.getByRole("menuitem", { name: SCHEMA_SKILL_RE }).click();
  await input.pressSequentially(" Review my orders schema");
  await input.press("Enter");

  await expect(page.getByText("they are read together")).toBeVisible();
  await expect(page.getByRole("button", { name: "Thought" })).toBeVisible();
});

test("shows the active skill's description in a tooltip", async ({ page }) => {
  await getInput(page).fill("/");
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText(SCHEMA_SKILL_DESCRIPTION);

  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await expect(page.getByRole("menu", { name: "Skills" })).toHaveCount(0);
});

test("pins the skill tooltip to its row inside the modal", async ({ page }) => {
  await page.getByRole("button", { name: "Modal" }).click();
  await getInput(page).fill("/");
  const row = page.getByRole("menuitem", { name: SCHEMA_SKILL_RE });
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText(SCHEMA_SKILL_DESCRIPTION);

  await expect
    .poll(async () => {
      const [rowBox, tooltipBox] = await Promise.all([
        row.boundingBox(),
        tooltip.boundingBox(),
      ]);
      if (!rowBox || !tooltipBox) return false;
      const isBeside =
        tooltipBox.x >= rowBox.x + rowBox.width ||
        tooltipBox.x + tooltipBox.width <= rowBox.x;
      return (
        isBeside && Math.abs(tooltipBox.y - rowBox.y) <= TOOLTIP_ALIGN_TOLERANCE
      );
    })
    .toBe(true);
});

test("stops a streaming answer", async ({ page }) => {
  await toggleSwitch(page, "Slow responses");
  await ask(page, INDEX_QUESTION);
  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible();

  await page.getByRole("button", { name: "Stop" }).click();

  await expect(page.getByText("Response stopped.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: RELATED_RESOURCES })
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
});

test("shows thinking while the answer pauses to search", async ({ page }) => {
  await toggleSwitch(page, "Search before answering");
  await ask(page, INDEX_QUESTION);
  await expect(
    page.getByText("Let me search the docs for that.")
  ).toBeVisible();

  const thinking = getConversation(page).getByText("Thinking", { exact: true });
  await expect(thinking).toBeAttached();
  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible({
    timeout: SEARCH_WAIT_MS,
  });
  await expect(thinking).toHaveCount(0);
});

test("retries an answer that failed", async ({ page }) => {
  await toggleSwitch(page, "Flaky responses");
  await ask(page, INDEX_QUESTION);
  await expect(page.getByText(SOMETHING_WENT_WRONG)).toBeVisible();

  await page.getByRole("button", { name: "Retry" }).first().click();

  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible();
  await expect(page.getByText(SOMETHING_WENT_WRONG)).toHaveCount(0);
});

test("recovers once rejected requests are switched off", async ({ page }) => {
  await toggleSwitch(page, REJECT_REQUESTS);
  await ask(page, INDEX_QUESTION);
  await expect(page.getByText(SOMETHING_WENT_WRONG)).toBeVisible();

  await toggleSwitch(page, REJECT_REQUESTS);
  await page.getByRole("button", { name: "Retry" }).first().click();

  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible();
});

test("sends feedback with a comment and keeps the rating", async ({ page }) => {
  await ask(page, INDEX_QUESTION);
  await expect(page.getByText(QUERY_PLANNER_TEXT)).toBeVisible();
  const notHelpful = page.getByRole("radio", { name: "Not helpful" });

  await notHelpful.click();
  await page
    .getByRole("textbox", { name: "What could be better?" })
    .fill("Show the shell output too.");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByText("Feedback submitted!")).toBeVisible();
  await page.getByRole("radio", { name: "Helpful", exact: true }).click();

  await expect(notHelpful).toBeChecked();
  await expect(page.getByText("Feedback could not be sent.")).toHaveCount(0);
});

test("sends an entry point prompt with its display text", async ({ page }) => {
  await page
    .getByRole("button", { name: "Ask the assistant about indexes" })
    .click();

  const feed = getConversation(page);
  await expect(feed.getByText("Ask about indexes")).toBeVisible();
  await expect(feed.getByText(QUERY_PLANNER_TEXT)).toBeVisible();
});

test("asks before sending an explain plan", async ({ page }) => {
  await page.getByRole("button", { name: "Interpret an explain plan" }).click();

  const card = page.getByRole("article", {
    name: "Confirm sending this message",
  });
  await expect(card.getByText("Explain plan metadata")).toBeVisible();
  await card.getByRole("button", { name: "Send", exact: true }).click();

  await expect(card.getByText("Sent", { exact: true })).toBeVisible();
  await expect(
    getConversation(page).getByText(QUERY_PLANNER_TEXT)
  ).toBeVisible();
});

test("shows the Atlas sign-in banner when switched on", async ({ page }) => {
  const banner = page.getByText("Not signed in to Atlas.");
  await expect(banner).toHaveCount(0);

  await toggleSwitch(page, "Sign-in banner");

  await expect(banner).toBeVisible();
});

test("keeps the draft across drawer, modal, and fullscreen", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Dark mode" }).click();
  const input = getInput(page);
  await input.fill(DRAFT);
  const region = page.getByRole("region", { name: ASSISTANT_REGION });
  const dialog = page.getByRole("dialog", { name: ASSISTANT_DIALOG });

  await page.getByRole("button", { name: "Modal" }).click();
  await expect(dialog).toBeVisible();
  await expect(input).toHaveText(DRAFT);

  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(region).toHaveAttribute("data-expanded", "true");
  await expect(input).toHaveText(DRAFT);
  const box = await region.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box?.width).toBe(viewport?.width);
  await expect(region).toHaveCSS("background-color", DARK_BACKGROUND);

  await page
    .getByRole("button", { name: "Full screen", pressed: true })
    .click();
  await expect(dialog).toBeVisible();
  await expect(input).toHaveText(DRAFT);
});

test("keeps the composer in view when the window is short", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const input = getInput(page);
  await expect(input).toBeInViewport({ ratio: 1 });

  await page.getByRole("button", { name: "Modal" }).click();
  await expect(input).toBeInViewport({ ratio: 1 });

  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(input).toBeInViewport({ ratio: 1 });
});
