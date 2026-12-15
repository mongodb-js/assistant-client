import type { ReactElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  getNearestEditorFromDOMNode,
} from "lexical";
import type { Assistant, AssistantTool } from "@mongodb-js/assistant-sdk";
import {
  createMockAssistant,
  type MockAssistantOptions,
} from "@mongodb-js/assistant-sdk/testing";
import { expect } from "vitest";
import { INPUT_LABEL } from "./constants.js";

export function renderWithAssistant<Metadata = unknown>({
  ui,
  ...options
}: MockAssistantOptions<Metadata> & {
  ui: (assistant: Assistant<Metadata>) => ReactElement;
}) {
  const mock = createMockAssistant<Metadata>(options);
  return { ...render(ui(mock.assistant)), ...mock };
}

export function waitForTurnToFinish<Metadata>(assistant: Assistant<Metadata>) {
  return waitFor(() => expect(assistant.getSnapshot().status).toBe("idle"));
}

export const getInput = () =>
  screen.getByRole("textbox", { name: INPUT_LABEL });

export const getConversation = () =>
  screen.getByRole("log", { name: "Conversation" });

/** jsdom can't type into Via's Lexical field, so tests edit its state directly. */
function updateDraft(update: () => void) {
  const editor = getNearestEditorFromDOMNode(getInput());
  if (!editor) throw new Error("The composer has no editor");
  act(() => editor.update(update, { discrete: true }));
}

/** Replaces the draft and puts the caret at its end. */
export function typeText(text: string) {
  updateDraft(() => {
    const node = $createTextNode(text);
    $getRoot().clear().append($createParagraphNode().append(node));
    node.select();
  });
}

/** Types at the caret, such as after a picked skill. */
export function insertText(text: string) {
  updateDraft(() => $getSelection()?.insertText(text));
}

export function typeAndSend(text: string) {
  typeText(text);
  fireEvent.keyDown(getInput(), { key: "Enter" });
}

export function makeTool<Metadata = unknown>(
  overrides: Partial<AssistantTool<unknown, unknown, Metadata>>
): AssistantTool<unknown, unknown, Metadata> {
  return {
    name: "create_index",
    description: "Creates an index.",
    inputSchema: { type: "object" },
    strict: false,
    execute: async () => ({ ok: true }),
    ...overrides,
  };
}
