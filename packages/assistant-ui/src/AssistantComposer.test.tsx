import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { AssistantTool, PreparedTurn } from "@mongodb-js/assistant-sdk";
import { AssistantChat } from "./AssistantChat.js";
import {
  getInput,
  renderWithAssistant,
  typeAndSend,
  typeText,
  waitForTurnToFinish,
} from "./testUtils.js";

const GATED_TOOL: AssistantTool = {
  name: "create_index",
  description: "Creates an index.",
  inputSchema: { type: "object" },
  strict: false,
  requiresApproval: true,
  execute: async () => ({ ok: true }),
};

const HIDDEN = { hidden: true };

describe("AssistantChat composer", () => {
  it("sends a new message while a call waits for approval", async () => {
    const { assistant, server } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({ tools: [GATED_TOOL] }),
      respond: ({ index }) =>
        index === 0
          ? [{ type: "function_call", name: GATED_TOOL.name, arguments: {} }]
          : [{ type: "text", text: "Indexes speed up queries." }],
    });

    typeAndSend("Index orders");
    await waitFor(() =>
      expect(assistant.getSnapshot().status).toBe("awaiting-approval")
    );
    typeAndSend("Never mind, what is an index?");

    expect(
      await screen.findByText("Indexes speed up queries.")
    ).toBeInTheDocument();
    expect(server.responseBodies()).toHaveLength(2);
  });

  it("disables starter prompts while a message is being prepared", async () => {
    let finishPreparing: () => void = () => undefined;
    const { assistant } = renderWithAssistant({
      ui: (assistant) => (
        <AssistantChat
          assistant={assistant}
          starterPrompts={[{ id: "indexes", label: "What is an index?" }]}
        />
      ),
      prepareTurn: () =>
        new Promise<PreparedTurn>(
          (resolve) => (finishPreparing = () => resolve({}))
        ),
      respond: () => [{ type: "text", text: "Ok." }],
    });

    void assistant.sendMessage("Diagnose my connection");
    await waitFor(() =>
      expect(assistant.getSnapshot().status).toBe("submitted")
    );

    expect(
      screen.getByRole("button", { name: "What is an index?" })
    ).toBeDisabled();
    finishPreparing();
    await waitForTurnToFinish(assistant);
  });

  it.each([
    [403, undefined, "You don't have access to the assistant here."],
    [
      404,
      "not_found_error",
      "This conversation is no longer available. Start a new chat.",
    ],
    [413, undefined, "Your message is too long. Shorten it and try again."],
  ])("explains an HTTP %i failure", async (status, code, message) => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => ({ status, body: { error: { code, message: "Failed" } } }),
    });

    typeAndSend("Hello");

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it("shows a skill's description in a tooltip instead of in its row", async () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      skillCatalog: [
        { name: "mongodb-schema-design", description: "Design schemas" },
        { name: "mongodb-query-optimizer", description: "Tune queries" },
      ],
      respond: () => [],
    });

    typeText("/");
    const menu = await screen.findByRole("menu", { name: "Skills" });
    expect(
      await within(menu).findByRole("menuitem", {
        name: "/mongodb-query-optimizer, Tune queries",
      })
    ).toBeInTheDocument();
    expect(within(menu).queryByText("Design schemas")).not.toBeInTheDocument();
    // jsdom can't open popovers, so the tooltip counts as hidden.
    expect(await screen.findByRole("tooltip", HIDDEN)).toHaveTextContent(
      "Design schemas"
    );

    fireEvent.keyDown(getInput(), { key: "ArrowDown" });

    await waitFor(() =>
      expect(screen.getByRole("tooltip", HIDDEN)).toHaveTextContent(
        "Tune queries"
      )
    );
  });
});
