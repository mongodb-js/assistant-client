import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { AssistantMessage, ToolCall } from "@mongodb-js/assistant-sdk";
import { AssistantToolCallCard } from "./AssistantToolCallCard.js";

const TOOL_CALL_ARTICLE = "Tool call: create_index";

function renderCard(toolCall: Partial<ToolCall>) {
  const call: ToolCall = {
    id: "call-1",
    name: "create_index",
    source: "client",
    input: { field: "customerId" },
    status: "succeeded",
    ...toolCall,
  };
  const message: AssistantMessage = {
    id: "message-1",
    role: "assistant",
    createdAt: new Date(0).toISOString(),
    status: "streaming",
    parts: [{ type: "tool-call", toolCall: call }],
    sources: [],
    promotions: [],
    followUps: [],
  };
  render(
    <AssistantToolCallCard
      toolCall={call}
      message={message}
      onApprovalDecision={vi.fn()}
    />
  );
}

describe("AssistantToolCallCard", () => {
  it.each([
    ["succeeded", "Ran create_index"],
    ["rejected", "Rejected create_index"],
    ["cancelled", "Cancelled create_index"],
    ["failed", "Failed to run create_index"],
  ] as const)("keeps a %s call in its tool call article", (status, header) => {
    renderCard({ status, error: status === "failed" ? "Boom" : undefined });

    const article = screen.getByRole("article", { name: TOOL_CALL_ARTICLE });
    expect(
      within(article).getByRole("button", { name: header })
    ).toBeInTheDocument();
  });

  it("disables the header while the call has nothing to show", () => {
    renderCard({ status: "running", input: undefined });

    expect(
      screen.getByRole("button", { name: "Running… create_index" })
    ).toBeDisabled();
  });

  it("lets a failed call without input open to its error", () => {
    renderCard({ status: "failed", input: undefined, error: "Boom" });

    expect(
      screen.getByRole("button", { name: "Failed to run create_index" })
    ).toBeEnabled();
    expect(screen.getByText("Boom")).toBeInTheDocument();
  });
});
