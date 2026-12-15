import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { Assistant } from "@mongodb-js/assistant-sdk";
import { createMockAssistant } from "@mongodb-js/assistant-sdk/testing";
import { useAssistantSkills } from "./hooks.js";
import { waitForTurnToFinish } from "./testUtils.js";

const LOADING = "Skills: loading";
const NONE = "none";

function SkillList({ assistant }: { assistant: Assistant }) {
  const { skills, isLoading } = useAssistantSkills({ assistant });
  return (
    <p>
      {isLoading
        ? LOADING
        : `Skills: ${skills.map(({ name }) => name).join(", ") || NONE}`}
    </p>
  );
}

describe("useAssistantSkills", () => {
  it("loads the enabled skills once per assistant", async () => {
    const { assistant, server } = createMockAssistant({
      respond: () => [],
      skillCatalog: [
        { name: "mongodb-query" },
        { name: "mongodb-schema-design" },
      ],
      skills: { enabled: ["mongodb-query"] },
    });
    const first = render(<SkillList assistant={assistant} />);

    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(
      await screen.findByText("Skills: mongodb-query")
    ).toBeInTheDocument();
    first.unmount();
    render(<SkillList assistant={assistant} />);

    expect(
      await screen.findByText("Skills: mongodb-query")
    ).toBeInTheDocument();
    expect(server.requests).toHaveLength(1);
  });

  it("loads again once the conversation changes after a failure", async () => {
    let isSignedIn = false;
    const { assistant } = createMockAssistant({
      respond: () => [{ type: "text", text: "Hi" }],
      skillCatalog: [{ name: "mongodb-query" }],
      failWith: ({ method }) =>
        method === "GET" && !isSignedIn ? 401 : undefined,
    });
    render(<SkillList assistant={assistant} />);
    expect(await screen.findByText(`Skills: ${NONE}`)).toBeInTheDocument();

    isSignedIn = true;
    await act(() => assistant.sendMessage("Hello"));

    expect(
      await screen.findByText("Skills: mongodb-query")
    ).toBeInTheDocument();
  });

  it("tries again once per turn, not on every streamed token", async () => {
    const { assistant, server } = createMockAssistant({
      respond: () => [{ type: "text", text: "A long answer", chunkSize: 1 }],
      eventDelayMs: 1,
      failWith: ({ method }) => (method === "GET" ? 401 : undefined),
    });
    render(<SkillList assistant={assistant} />);
    expect(await screen.findByText(`Skills: ${NONE}`)).toBeInTheDocument();

    // waitFor polls outside act, so React applies each snapshot change as it happens.
    void assistant.sendMessage("Hello");
    await waitForTurnToFinish(assistant);

    const skillRequestCount = () =>
      server.requests.filter(({ method }) => method === "GET").length;
    await waitFor(() => expect(skillRequestCount()).toBe(2));
    expect(skillRequestCount()).toBe(2);
  });

  it("drops the previous assistant's skills", async () => {
    const make = (name: string) =>
      createMockAssistant({ respond: () => [], skillCatalog: [{ name }] })
        .assistant;
    const view = render(<SkillList assistant={make("mongodb-query")} />);
    expect(
      await screen.findByText("Skills: mongodb-query")
    ).toBeInTheDocument();

    view.rerender(<SkillList assistant={make("mongodb-schema-design")} />);

    expect(screen.getByText(LOADING)).toBeInTheDocument();
  });

  it("shows no skills when the catalogue cannot load", async () => {
    const { assistant } = createMockAssistant({
      respond: () => [],
      failWith: () => 500,
    });
    render(<SkillList assistant={assistant} />);

    expect(await screen.findByText(`Skills: ${NONE}`)).toBeInTheDocument();
  });
});
