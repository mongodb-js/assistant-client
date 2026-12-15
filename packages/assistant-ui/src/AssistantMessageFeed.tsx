import { useMemo, type CSSProperties, type ReactNode } from "react";
import {
  Description,
  MessageFeed,
  MessageFeedStatus,
  Text,
  ThinkingSparkle,
} from "@via-ds/components";
import type { Assistant, AssistantSnapshot } from "@mongodb-js/assistant-sdk";
import {
  AssistantMessageView,
  type ToolRenderers,
} from "./AssistantMessageView.js";
import { SkillUrlsContext } from "./AssistantMarkdown.js";
import { useAssistantSelector, useAssistantSkills } from "./hooks.js";
import { useLinkClickHandlers, type NavigationHandler } from "./navigation.js";
import { GUTTER } from "./constants.js";
import { PromptButton, PromptGroup } from "./PromptGroup.js";

const DEFAULT_EMPTY_TITLE = "Hello! How can I help you?";
const DEFAULT_EMPTY_DESCRIPTION =
  "I'm here to give expert guidance and recommendations for all things MongoDB.";
const FEED_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};
/** Via's feed pads its blocks vertically and leaves the side gutter to us. */
const VIEWPORT_STYLE: CSSProperties = { paddingInline: GUTTER };
/** Scrolls when space is short, so the composer stays visible. */
const EMPTY_STATE_SCROLL_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
};
const CENTERED_EMPTY_STATE_SCROLL_STYLE: CSSProperties = {
  ...EMPTY_STATE_SCROLL_STYLE,
  flex: "0 1 auto",
};
/** Pinned above the composer until the first message. */
const EMPTY_STATE_STYLE: CSSProperties = {
  marginTop: "auto",
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: "var(--via-space-200)",
  padding: `var(--via-space-600) ${GUTTER} var(--via-space-400)`,
};
const CENTERED_EMPTY_STATE_STYLE: CSSProperties = {
  ...EMPTY_STATE_STYLE,
  alignItems: "center",
  textAlign: "center",
};
/** Adds to the empty state's gap for 16px above the suggested prompts. */
const STARTER_PROMPTS_STYLE: CSSProperties = {
  alignSelf: "stretch",
  marginTop: "var(--via-space-200)",
};
const RESPONSE_STATUS = {
  streaming: MessageFeedStatus.InProgress,
  complete: MessageFeedStatus.Completed,
  stopped: MessageFeedStatus.Cancelled,
  failed: MessageFeedStatus.Failed,
} as const;

/** Shown before the first message. */
export interface EmptyState {
  title?: string;
  /** Pass `null` to hide the default description. */
  description?: ReactNode;
}

export interface StarterPrompt {
  id: string;
  label: string;
  /** Sent instead of the label, which stays in the transcript. */
  prompt?: string;
}

export interface AssistantMessageFeedProps<Metadata> {
  assistant: Assistant<Metadata>;
  starterPrompts?: readonly StarterPrompt[];
  emptyState?: EmptyState;
  /** Centers the empty state, for fullscreen. Otherwise it sits above the composer. */
  centerEmptyState?: boolean;
  onNavigate?: NavigationHandler;
  toolRenderers?: ToolRenderers<Metadata>;
}

function selectResponseStatus<Metadata>({
  status,
  messages,
}: AssistantSnapshot<Metadata>): MessageFeedStatus | undefined {
  if (status === "submitted") return MessageFeedStatus.Queued;
  const last = messages.at(-1);
  return last?.role === "assistant" ? RESPONSE_STATUS[last.status] : undefined;
}

/** Top-anchored: each new question pins to the top and its answer flows below. */
export function AssistantMessageFeed<Metadata>({
  assistant,
  starterPrompts = [],
  emptyState,
  centerEmptyState = false,
  onNavigate,
  toolRenderers,
}: AssistantMessageFeedProps<Metadata>) {
  const messages = useAssistantSelector({
    assistant,
    select: ({ messages }) => messages,
  });
  const responseStatus = useAssistantSelector({
    assistant,
    select: selectResponseStatus,
  });
  const isIdle = useAssistantSelector({
    assistant,
    select: ({ status }) => status === "idle",
  });
  const canFollowUp = useAssistantSelector({
    assistant,
    select: ({ status, conversationFull }) =>
      status === "idle" && !conversationFull,
  });
  const linkClickHandlers = useLinkClickHandlers({ assistant, onNavigate });
  const { skills } = useAssistantSkills({ assistant });
  const skillUrls = useMemo(
    () =>
      new Map(
        skills.flatMap(({ name, url }) => (url ? [[name, url] as const] : []))
      ),
    [skills]
  );
  const latest = messages.at(-1);
  const followUps =
    canFollowUp && latest?.role === "assistant" && latest.status === "complete"
      ? latest.followUps
      : [];

  if (messages.length === 0) {
    const description =
      emptyState?.description === undefined
        ? DEFAULT_EMPTY_DESCRIPTION
        : emptyState.description;
    return (
      <div
        style={
          centerEmptyState
            ? CENTERED_EMPTY_STATE_SCROLL_STYLE
            : EMPTY_STATE_SCROLL_STYLE
        }
      >
        <div
          style={
            centerEmptyState ? CENTERED_EMPTY_STATE_STYLE : EMPTY_STATE_STYLE
          }
        >
          <ThinkingSparkle isAnimated={false} size="large" />
          <Text textStyle="heading4" elementType="h2">
            {emptyState?.title ?? DEFAULT_EMPTY_TITLE}
          </Text>
          {description ? <Description>{description}</Description> : null}
          {starterPrompts.length > 0 ? (
            <div style={STARTER_PROMPTS_STYLE}>
              <PromptGroup
                label="Suggested prompts"
                isLabelVisible={!centerEmptyState}
                orientation={centerEmptyState ? "row" : "column"}
              >
                {starterPrompts.map(({ id, label, prompt }) => (
                  <PromptButton
                    key={id}
                    isDisabled={!isIdle}
                    onPress={() =>
                      void assistant.sendMessage({
                        text: prompt ?? label,
                        displayText: prompt ? label : undefined,
                        source: "suggested",
                        suggestedPromptId: id,
                      })
                    }
                  >
                    {label}
                  </PromptButton>
                ))}
              </PromptGroup>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div {...linkClickHandlers} style={FEED_STYLE}>
      <SkillUrlsContext.Provider value={skillUrls}>
        <MessageFeed
          aria-label="Conversation"
          responseStatus={responseStatus}
          style={VIEWPORT_STYLE}
        >
          {messages.map((message) => (
            <AssistantMessageView
              key={message.id}
              assistant={assistant}
              message={message}
              toolRenderers={toolRenderers}
            />
          ))}
          {followUps.length > 0 ? (
            <PromptGroup label="Suggested follow-ups">
              {followUps.map((prompt) => (
                <PromptButton
                  key={prompt}
                  onPress={() =>
                    void assistant.sendMessage({
                      text: prompt,
                      source: "follow-up",
                    })
                  }
                >
                  {prompt}
                </PromptButton>
              ))}
            </PromptGroup>
          ) : null}
        </MessageFeed>
      </SkillUrlsContext.Provider>
    </div>
  );
}
