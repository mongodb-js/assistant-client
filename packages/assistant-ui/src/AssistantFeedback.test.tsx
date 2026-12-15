import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { AssistantMessage } from "@mongodb-js/assistant-sdk";
import type { MockAssistantOptions } from "@mongodb-js/assistant-sdk/testing";
import { AssistantChat } from "./AssistantChat.js";
import { renderWithAssistant, typeAndSend } from "./testUtils.js";

// A 500 from the feedback endpoint maps to the "server" error code's message.
const FEEDBACK_ERROR = "Something went wrong.";
const HELPFUL = "Helpful";
const NOT_HELPFUL = "Not helpful";
const COMMENT_LABEL = "What could be better?";
const FEEDBACK_SUBMITTED = "Feedback submitted!";
const SEND_FEEDBACK = "Send feedback";
const SKIP = "Skip";
const COPY_MESSAGE = "Copy message";
const SAVED_CONVERSATION_VERSION = 1;
const SERVER_ERROR_STATUS = 500;

const isFeedbackPath = (path: string) => path.endsWith("/feedback");
const failFeedback = ({ path }: { path: string }) =>
  isFeedbackPath(path) ? SERVER_ERROR_STATUS : undefined;

function renderAnswer(options: Partial<MockAssistantOptions> = {}) {
  const mock = renderWithAssistant({
    ui: (assistant) => <AssistantChat assistant={assistant} />,
    respond: () => [{ type: "text", text: "Use $lookup." }],
    ...options,
  });
  typeAndSend("How do I join?");
  return {
    ...mock,
    feedbackBodies: () =>
      mock.server.requests
        .filter(({ path }) => isFeedbackPath(path))
        .map(({ body }) => body),
  };
}

const getHelpful = () => screen.getByRole("radio", { name: HELPFUL });
const getNotHelpful = () => screen.getByRole("radio", { name: NOT_HELPFUL });
const getCommentInput = () =>
  screen.getByRole("textbox", { name: COMMENT_LABEL });
const queryCommentInput = () =>
  screen.queryByRole("textbox", { name: COMMENT_LABEL });

function savedMessage(
  message: Pick<AssistantMessage, "id" | "role"> & { text: string }
): AssistantMessage {
  return {
    id: message.id,
    role: message.role,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "complete",
    parts: [{ type: "text", text: message.text }],
    sources: [],
    promotions: [],
    followUps: [],
  };
}

describe("MessageFeedback", () => {
  it("sends a thumbs down with its comment, focusing the comment first", async () => {
    const { feedbackBodies } = renderAnswer({ privacy: { store: true } });

    fireEvent.click(await screen.findByRole("radio", { name: NOT_HELPFUL }));
    expect(getCommentInput()).toHaveFocus();
    fireEvent.change(getCommentInput(), {
      target: { value: "Needs an example" },
    });
    fireEvent.click(screen.getByRole("button", { name: SEND_FEEDBACK }));

    expect(await screen.findByText(FEEDBACK_SUBMITTED)).toBeInTheDocument();
    expect(getNotHelpful()).toHaveAttribute("aria-checked", "true");
    expect(queryCommentInput()).not.toBeInTheDocument();
    expect(feedbackBodies()).toEqual([
      {
        rating: false,
        comment: "Needs an example",
        alwaysStoreCommentOverride: true,
      },
    ]);
  });

  it("sends a thumbs up once, confirms it, and keeps it selected", async () => {
    const { feedbackBodies } = renderAnswer();

    fireEvent.click(await screen.findByRole("radio", { name: HELPFUL }));
    fireEvent.click(getNotHelpful());
    expect(await screen.findByText(FEEDBACK_SUBMITTED)).toBeInTheDocument();
    fireEvent.click(getNotHelpful());

    expect(getHelpful()).toBeEnabled();
    expect(getHelpful()).toHaveAttribute("aria-checked", "true");
    expect(getNotHelpful()).toHaveAttribute("aria-checked", "false");
    expect(queryCommentInput()).not.toBeInTheDocument();
    expect(feedbackBodies()).toEqual([{ rating: true }]);
  });

  it("shows a restored rating without a submitted confirmation", () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [],
      initialState: {
        version: SAVED_CONVERSATION_VERSION,
        threadId: "thread_saved",
        messages: [
          savedMessage({ id: "msg_user", role: "user", text: "Hi" }),
          {
            ...savedMessage({
              id: "msg_answer",
              role: "assistant",
              text: "Hello",
            }),
            responseId: "resp_saved",
            feedback: { rating: true, hasComment: false },
          },
        ],
      },
    });

    expect(getHelpful()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText(FEEDBACK_SUBMITTED)).not.toBeInTheDocument();
  });

  it("sends a thumbs down without a comment when the comment is skipped", async () => {
    const { feedbackBodies } = renderAnswer();

    fireEvent.click(await screen.findByRole("radio", { name: NOT_HELPFUL }));
    fireEvent.click(screen.getByRole("button", { name: SKIP }));

    expect(await screen.findByText(FEEDBACK_SUBMITTED)).toBeInTheDocument();
    expect(getNotHelpful()).toHaveAttribute("aria-checked", "true");
    expect(queryCommentInput()).not.toBeInTheDocument();
    expect(feedbackBodies()).toEqual([{ rating: false }]);
  });

  it("says when feedback could not be sent and lets the user try again", async () => {
    const { feedbackBodies } = renderAnswer({
      failWith: failFeedback,
    });

    fireEvent.click(await screen.findByRole("radio", { name: HELPFUL }));

    expect(await screen.findByText(FEEDBACK_ERROR)).toBeInTheDocument();
    expect(getHelpful()).toHaveAttribute("aria-checked", "false");
    fireEvent.click(getHelpful());

    await waitFor(() => expect(feedbackBodies()).toHaveLength(2));
  });

  it("shows a message specific to why feedback could not be sent", async () => {
    const RATE_LIMITED_STATUS = 429;
    renderAnswer({
      failWith: ({ path }) =>
        isFeedbackPath(path) ? RATE_LIMITED_STATUS : undefined,
    });

    fireEvent.click(await screen.findByRole("radio", { name: HELPFUL }));

    expect(
      await screen.findByText("Too many requests. Try again in a moment.")
    ).toBeInTheDocument();
    expect(screen.queryByText(FEEDBACK_ERROR)).not.toBeInTheDocument();
  });

  it("closes the comment form when a thumbs up replaces the thumbs down", async () => {
    renderAnswer({
      failWith: failFeedback,
    });

    fireEvent.click(await screen.findByRole("radio", { name: NOT_HELPFUL }));
    fireEvent.click(getHelpful());

    expect(await screen.findByText(FEEDBACK_ERROR)).toBeInTheDocument();
    expect(queryCommentInput()).not.toBeInTheDocument();
    expect(getNotHelpful()).toHaveAttribute("aria-checked", "false");
  });

  it("opens the comment form without an earlier thumbs up's error", async () => {
    renderAnswer({
      failWith: failFeedback,
    });

    fireEvent.click(await screen.findByRole("radio", { name: HELPFUL }));
    expect(await screen.findByText(FEEDBACK_ERROR)).toBeInTheDocument();
    fireEvent.click(getNotHelpful());

    expect(getCommentInput()).toBeInTheDocument();
    expect(screen.queryByText(FEEDBACK_ERROR)).not.toBeInTheDocument();
  });

  it("locks the comment form while it sends and keeps the draft after a failure", async () => {
    const { feedbackBodies } = renderAnswer({
      failWith: failFeedback,
    });
    const getSend = () => screen.getByRole("button", { name: SEND_FEEDBACK });

    fireEvent.click(await screen.findByRole("radio", { name: NOT_HELPFUL }));
    fireEvent.change(getCommentInput(), { target: { value: "Too long" } });
    fireEvent.click(getSend());
    expect(getSend()).toHaveAttribute("aria-disabled", "true");
    expect(getCommentInput()).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("button", { name: SKIP }));

    expect(await screen.findByText(FEEDBACK_ERROR)).toBeInTheDocument();
    expect(getSend()).not.toHaveAttribute("aria-disabled");
    expect(getCommentInput()).toHaveValue("Too long");
    expect(feedbackBodies()).toEqual([
      expect.objectContaining({ rating: false, comment: "Too long" }),
    ]);
  });

  it("sends the kept comment again after a failure and locks once it succeeds", async () => {
    let feedbackAttempts = 0;
    const { feedbackBodies } = renderAnswer({
      failWith: ({ path }) =>
        isFeedbackPath(path) && feedbackAttempts++ === 0
          ? SERVER_ERROR_STATUS
          : undefined,
    });
    const getSend = () => screen.getByRole("button", { name: SEND_FEEDBACK });

    fireEvent.click(await screen.findByRole("radio", { name: NOT_HELPFUL }));
    fireEvent.change(getCommentInput(), { target: { value: "Too long" } });
    fireEvent.click(getSend());
    expect(await screen.findByText(FEEDBACK_ERROR)).toBeInTheDocument();
    fireEvent.click(getSend());

    expect(await screen.findByText(FEEDBACK_SUBMITTED)).toBeInTheDocument();
    expect(screen.queryByText(FEEDBACK_ERROR)).not.toBeInTheDocument();
    expect(getNotHelpful()).toHaveAttribute("aria-checked", "true");
    expect(feedbackBodies()).toEqual([
      expect.objectContaining({ rating: false, comment: "Too long" }),
      expect.objectContaining({ rating: false, comment: "Too long" }),
    ]);
  });

  it("offers a rating for a stopped turn that already has a response", () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [],
      initialState: {
        version: SAVED_CONVERSATION_VERSION,
        threadId: "thread_saved",
        messages: [
          savedMessage({ id: "msg_user", role: "user", text: "Hi" }),
          {
            ...savedMessage({
              id: "msg_answer",
              role: "assistant",
              text: "Partial",
            }),
            status: "stopped",
            responseId: "resp_1",
          },
        ],
      },
    });

    expect(getHelpful()).toBeInTheDocument();
  });

  it("is hidden for an answer without a response to rate", () => {
    renderWithAssistant({
      ui: (assistant) => <AssistantChat assistant={assistant} />,
      respond: () => [],
      initialState: {
        version: SAVED_CONVERSATION_VERSION,
        threadId: "thread_saved",
        messages: [
          savedMessage({ id: "msg_user", role: "user", text: "Hi" }),
          savedMessage({ id: "msg_answer", role: "assistant", text: "Hello" }),
        ],
      },
    });

    expect(screen.getByText("Hello")).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: HELPFUL })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY_MESSAGE })
    ).toBeInTheDocument();
  });
});
