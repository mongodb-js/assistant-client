import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type { AssistantTool } from "@mongodb-js/assistant-sdk";
import { AssistantChat } from "./AssistantChat.js";
import {
  RESUMED_THINKING_DELAY_MS,
  THINKING_ROTATION_INTERVAL_MS,
} from "./AssistantMessageView.js";
import { ASSISTANT_NAME } from "./constants.js";
import { renderWithAssistant } from "./testUtils.js";

const GATED_TOOL: AssistantTool = {
  name: "create_index",
  description: "Creates an index.",
  inputSchema: { type: "object" },
  strict: false,
  requiresApproval: true,
  execute: async () => ({ ok: true }),
};

const FOUND_IT_RE = /Found it\./;

describe("AssistantChat shell", () => {
  it("does not show thinking while a call waits for the user's approval", async () => {
    const { assistant } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      prepareTurn: () => ({ tools: [GATED_TOOL] }),
      respond: () => [
        { type: "function_call", name: GATED_TOOL.name, arguments: {} },
      ],
    });

    void assistant.sendMessage("Index orders");
    await waitFor(() =>
      expect(assistant.getSnapshot().status).toBe("awaiting-approval")
    );

    expect(screen.queryByText("Thinking")).not.toBeInTheDocument();
  });

  describe("when the answer pauses after its first text", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    function renderPause(pauseMs: number) {
      const { assistant } = renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => [
          { type: "text", text: "Let me search." },
          { type: "delay", ms: pauseMs },
          { type: "text", text: "Found it." },
        ],
      });
      void assistant.sendMessage("Search the docs");
    }

    it("shows thinking once the pause passes the delay", async () => {
      renderPause(1000);
      await advance(0);
      expect(screen.getByText("Let me search.")).toBeInTheDocument();

      await advance(RESUMED_THINKING_DELAY_MS - 1);
      expect(screen.queryByText("Thinking")).not.toBeInTheDocument();
      await advance(1);
      expect(screen.getByText("Thinking")).toBeInTheDocument();

      await advance(1000);
      expect(screen.getByText(FOUND_IT_RE)).toBeInTheDocument();
      expect(screen.queryByText("Thinking")).not.toBeInTheDocument();
    });

    it("does not flash thinking for a shorter pause", async () => {
      const pauseMs = RESUMED_THINKING_DELAY_MS - 100;
      renderPause(pauseMs);
      await advance(0);

      await advance(pauseMs - 1);
      expect(screen.queryByText("Thinking")).not.toBeInTheDocument();
      await advance(RESUMED_THINKING_DELAY_MS);
      expect(screen.getByText(FOUND_IT_RE)).toBeInTheDocument();
      expect(screen.queryByText("Thinking")).not.toBeInTheDocument();
    });
  });

  describe("while thinking", () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("rotates the thinking verb at the rotation interval", async () => {
      const { assistant } = renderWithAssistant({
        ui: (assistant) => <AssistantChat assistant={assistant} />,
        respond: () => [{ type: "delay", ms: 60_000 }],
      });
      void assistant.sendMessage("Search the docs");
      const advance = (ms: number) =>
        act(() => vi.advanceTimersByTimeAsync(ms));
      await advance(0);
      await advance(0);

      const getVerb = () =>
        screen
          .getByText("Thinking")
          .parentElement?.querySelector("[aria-hidden='true']")?.textContent;
      const firstVerb = getVerb();
      expect(firstVerb).toBeTruthy();

      await advance(THINKING_ROTATION_INTERVAL_MS - 1);
      expect(getVerb()).toBe(firstVerb);
      await advance(1);
      expect(getVerb()).not.toBe(firstVerb);
    });
  });

  it("keeps the chat mounted when darkMode switches from inherited to explicit", () => {
    const { rerender, assistant } = renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [],
    });
    const chat = screen.getByRole("region", { name: ASSISTANT_NAME });

    rerender(<AssistantChat assistant={assistant} darkMode />);

    expect(screen.getByRole("region", { name: ASSISTANT_NAME })).toBe(chat);
  });
});
