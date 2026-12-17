import {
  memo,
  useCallback,
  useEffect,
  useState,
  type ComponentType,
  type CSSProperties,
} from "react";
import {
  Banner,
  Body,
  Button,
  Description,
  Disclosure,
  DisclosureHeader,
  DisclosurePanel,
  DisclosureTrigger,
  Message,
  PromotionBanner,
  Text,
  ThinkingBlock,
} from "@via-ds/components";
import {
  getMessageText,
  isNavigableUrl,
  type ApprovalDecision,
  type Assistant,
  type AssistantError,
  type AssistantMessage,
  type Promotion,
  type SourceLink,
  type ToolCall,
} from "@mongodb-js/assistant-sdk";
import { AssistantConfirmationCard } from "./AssistantConfirmationCard.js";
import { CodeCopyContext, MarkdownText } from "./AssistantMarkdown.js";
import { AssistantMessageActions } from "./AssistantMessageActions.js";
import {
  AssistantNavigationCard,
  getNavigationDestination,
  hasNavigationLinks,
} from "./AssistantNavigationCard.js";
import {
  AssistantToolCallCard,
  type ToolCallRendererProps,
} from "./AssistantToolCallCard.js";
import { ASSISTANT_NAME, ITEM_COPIED_EVENT } from "./constants.js";
import {
  CONVERSATION_LIMIT,
  DEFAULT_ERROR_MESSAGE,
  ERROR_MESSAGES,
} from "./errorMessages.js";
import { useAssistantSelector } from "./hooks.js";
import { LinkScope, NEW_TAB_TARGET, SafeLink } from "./navigation.js";

/** Keyed by `ToolCall.name`. Calls without a renderer use the default card. */
export type ToolRenderers<Metadata = unknown> = Readonly<
  Record<string, ComponentType<ToolCallRendererProps<Metadata>>>
>;

/** Own properties only, so a call named like an `Object` method gets the default card. */
export function getCustomRenderer<Metadata>({
  toolRenderers,
  name,
}: {
  toolRenderers?: ToolRenderers<Metadata>;
  name: string;
}): ComponentType<ToolCallRendererProps<Metadata>> | undefined {
  return toolRenderers && Object.hasOwn(toolRenderers, name)
    ? toolRenderers[name]
    : undefined;
}

export interface AssistantMessageViewProps<Metadata> {
  assistant: Assistant<Metadata>;
  message: AssistantMessage<Metadata>;
  toolRenderers?: ToolRenderers<Metadata>;
}

const ASSISTANT_MESSAGE_LABEL = `${ASSISTANT_NAME} said`;
const SOURCES_LABEL = "Related resources";
const FOOTER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
};
const SOURCES_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  margin: 0,
  paddingInlineStart: 16,
};

const THOUGHT_LABEL = "Thought";
const MS_PER_SECOND = 1000;
/** Skips the short pause after the last text, before the response completes. */
export const RESUMED_THINKING_DELAY_MS = 600;
export const THINKING_ROTATION_INTERVAL_MS = 2500;

const PROMOTION_SHOWN_EVENT = "Assistant Promotion Shown";
const PROMOTION_CLICKED_EVENT = "Assistant Promotion Clicked";

/** Promotions already reported as shown in the current conversation, so remounts do not report them again. */
const shownPromotions = new WeakMap<
  Assistant,
  { threadId: string; keys: Set<string> }
>();

/** Only the host's own tools get the navigation card by default; MCP output is not trusted to link. */
function getDefaultRenderer<Metadata>(
  toolCall: ToolCall
): ComponentType<ToolCallRendererProps<Metadata>> {
  return toolCall.source === "client" && hasNavigationLinks(toolCall)
    ? AssistantNavigationCard
    : AssistantToolCallCard;
}

function getRenderer<Metadata>({
  toolRenderers,
  toolCall,
}: {
  toolRenderers?: ToolRenderers<Metadata>;
  toolCall: ToolCall;
}): ComponentType<ToolCallRendererProps<Metadata>> {
  return (
    getCustomRenderer({ toolRenderers, name: toolCall.name }) ??
    getDefaultRenderer<Metadata>(toolCall)
  );
}

function AssistantMessageViewComponent<Metadata>({
  assistant,
  message,
  toolRenderers,
}: AssistantMessageViewProps<Metadata>) {
  if (message.role === "user") {
    return (
      <>
        <Message id={message.id} participant="user">
          <LinkScope kind="markdown" messageId={message.id}>
            <MarkdownText
              text={message.displayText ?? getMessageText(message)}
            />
          </LinkScope>
        </Message>
        {message.confirmation ? (
          <AssistantConfirmationCard
            assistant={assistant}
            message={message}
            confirmation={message.confirmation}
          />
        ) : null}
      </>
    );
  }
  return (
    <AssistantResponse
      assistant={assistant}
      message={message}
      toolRenderers={toolRenderers}
    />
  );
}

/**
  Finished messages keep their identity across snapshots, so memo
  re-renders only the message that is streaming.
 */
export const AssistantMessageView = memo(
  AssistantMessageViewComponent
) as typeof AssistantMessageViewComponent;

function AssistantResponse<Metadata>({
  assistant,
  message,
  toolRenderers,
}: AssistantMessageViewProps<Metadata>) {
  // Retry replaces the latest answer, so it waits for the turn to settle and for room to resend.
  const canRetry = useAssistantSelector({
    assistant,
    select: ({ messages, status, conversationFull }) =>
      messages.at(-1)?.id === message.id &&
      (status === "idle" || status === "error") &&
      !conversationFull,
  });
  const latestError = useAssistantSelector({
    assistant,
    select: (snapshot) =>
      snapshot.messages.at(-1)?.id === message.id ? snapshot.error : undefined,
  });
  // The snapshot keeps only the latest error, so an earlier failure remembers its own.
  const [ownError, setOwnError] = useState<AssistantError>();
  useEffect(() => {
    if (latestError) setOwnError(latestError);
  }, [latestError]);
  const error =
    latestError ?? (message.status === "failed" ? ownError : undefined);
  const isStreaming = message.status === "streaming";
  const skills = message.parts.flatMap((part) =>
    part.type === "skill" ? [part] : []
  );
  const hasText = message.parts.some(({ type }) => type === "text");
  const isAwaitingApproval = message.parts.some(
    (part) =>
      part.type === "tool-call" && part.toolCall.status === "pending-approval"
  );
  const isSkillRunning = skills.some(({ status }) => status === "running");
  // Working whenever no text is arriving, but not while waiting on the user.
  const isWorking =
    isStreaming &&
    !isAwaitingApproval &&
    (!message.isWritingText || isSkillRunning);
  // The top block covers work before the first text; later pauses show below the text.
  const isThinking = isWorking && (!hasText || isSkillRunning);
  const isThinkingAfterText = useDelayedFlag({
    value: isWorking && !isThinking,
    delayMs: RESUMED_THINKING_DELAY_MS,
  });
  const retry = canRetry ? () => void assistant.retry() : undefined;
  const thinkingSeconds = useThinkingSeconds({
    createdAt: message.createdAt,
    isThinking,
  });
  const onCopyCode = useCallback(
    () =>
      assistant.track(
        { name: ITEM_COPIED_EVENT, item_copied: "code" },
        { messageId: message.id }
      ),
    [assistant, message.id]
  );
  const hasFooter =
    message.verifiedAnswer !== undefined ||
    message.promotions.length > 0 ||
    message.sources.length > 0;

  return (
    <Message
      id={message.id}
      participant="assistant"
      label={ASSISTANT_MESSAGE_LABEL}
      isStreaming={isStreaming}
    >
      {isThinking || skills.length > 0 ? (
        <ThinkingBlock
          status={isThinking ? "in_progress" : "completed"}
          label={getThoughtLabel(thinkingSeconds)}
          rotationInterval={THINKING_ROTATION_INTERVAL_MS}
        >
          {skills.map((skill, index) => (
            <Body key={`${skill.name}_${index}`}>
              {`${skill.status === "running" ? "Using" : "Used"} ${skill.name}`}
            </Body>
          ))}
        </ThinkingBlock>
      ) : null}

      {message.parts.map((part, index) => {
        if (part.type === "text") {
          return (
            <LinkScope key={index} kind="markdown" messageId={message.id}>
              <CodeCopyContext.Provider value={onCopyCode}>
                <MarkdownText text={part.text} />
              </CodeCopyContext.Provider>
            </LinkScope>
          );
        }
        if (part.type !== "tool-call") return null;
        const { toolCall } = part;
        return (
          <ToolCallPart
            key={toolCall.id}
            assistant={assistant}
            message={message}
            toolCall={toolCall}
            Renderer={getRenderer({ toolRenderers, toolCall })}
          />
        );
      })}

      {isThinkingAfterText ? (
        <ThinkingBlock
          status="in_progress"
          rotationInterval={THINKING_ROTATION_INTERVAL_MS}
        />
      ) : null}

      {message.status === "stopped" ? (
        <Description>Response stopped.</Description>
      ) : null}
      {message.status === "failed" && error?.code !== CONVERSATION_LIMIT ? (
        <ErrorBanner
          error={error}
          onRetry={!error || error.retryable ? retry : undefined}
        />
      ) : null}

      {hasFooter ? (
        <footer slot="footer" style={FOOTER_STYLE}>
          {message.verifiedAnswer ? (
            <Banner variant="success">Verified by MongoDB staff.</Banner>
          ) : null}
          {message.promotions.map((promotion) => (
            <PromotionView
              key={promotion.id}
              assistant={assistant}
              messageId={message.id}
              promotion={promotion}
            />
          ))}
          {message.sources.length > 0 ? (
            <SourcesDisclosure
              messageId={message.id}
              sources={message.sources}
            />
          ) : null}
        </footer>
      ) : null}

      {message.status !== "streaming" ? (
        <AssistantMessageActions
          assistant={assistant}
          message={message}
          // The error banner above already offers retry.
          onRetry={message.status === "failed" ? undefined : retry}
        />
      ) : null}
    </Message>
  );
}

/**
  Seconds from the message's start until thinking settled. Measured only
  when thinking settles while mounted, so restored messages have none.
 */
/** Counts only time spent thinking, not time waiting on the user. */
function useThinkingSeconds({
  createdAt,
  isThinking,
}: {
  createdAt: string;
  isThinking: boolean;
}): number | undefined {
  const [wasThinking, setWasThinking] = useState(isThinking);
  const [startedAt, setStartedAt] = useState(() => Date.parse(createdAt));
  const [thoughtMs, setThoughtMs] = useState(0);
  const [seconds, setSeconds] = useState<number>();
  if (wasThinking !== isThinking) {
    setWasThinking(isThinking);
    const now = Date.now();
    if (isThinking) {
      setStartedAt(now);
      setSeconds(undefined);
    } else {
      const totalMs = thoughtMs + now - startedAt;
      setThoughtMs(totalMs);
      setSeconds(Math.max(1, Math.round(totalMs / MS_PER_SECOND)));
    }
  }
  return seconds;
}

/** True once `value` has stayed true for `delayMs`. */
function useDelayedFlag({
  value,
  delayMs,
}: {
  value: boolean;
  delayMs: number;
}): boolean {
  const [isDelayed, setIsDelayed] = useState(false);
  useEffect(() => {
    if (!value) {
      setIsDelayed(false);
      return;
    }
    const timeout = setTimeout(() => setIsDelayed(true), delayMs);
    return () => clearTimeout(timeout);
  }, [value, delayMs]);
  return value && isDelayed;
}

function getThoughtLabel(seconds?: number): string {
  return seconds === undefined
    ? THOUGHT_LABEL
    : `${THOUGHT_LABEL} for ${seconds}s`;
}

function ToolCallPart<Metadata>({
  assistant,
  message,
  toolCall,
  Renderer,
}: {
  assistant: Assistant<Metadata>;
  message: AssistantMessage<Metadata>;
  toolCall: ToolCall;
  Renderer: ComponentType<ToolCallRendererProps<Metadata>>;
}) {
  const { id } = toolCall;
  const onApprovalDecision = useCallback(
    (decision: ApprovalDecision) => assistant.respondToApproval(id, decision),
    [assistant, id]
  );
  return (
    <LinkScope
      kind="tool"
      messageId={message.id}
      destination={getNavigationDestination(toolCall)}
    >
      <Renderer
        toolCall={toolCall}
        message={message}
        onApprovalDecision={onApprovalDecision}
      />
    </LinkScope>
  );
}

function ErrorBanner({
  error,
  onRetry,
}: {
  error?: AssistantError;
  onRetry?: () => void;
}) {
  return (
    <Banner variant="error">
      {error ? ERROR_MESSAGES[error.code] : DEFAULT_ERROR_MESSAGE}{" "}
      {onRetry ? (
        <Button variant="tertiary" size="small" onPress={onRetry}>
          Retry
        </Button>
      ) : null}
      {error?.requestId ? (
        <Description>Error ID: {error.requestId}</Description>
      ) : null}
    </Banner>
  );
}

/** Records a promotion as shown in the current conversation. False if it already was. */
function markPromotionShown<Metadata>({
  assistant,
  key,
}: {
  assistant: Assistant<Metadata>;
  key: string;
}): boolean {
  const { threadId } = assistant.getSnapshot();
  let shown = shownPromotions.get(assistant);
  if (shown?.threadId !== threadId) {
    shown = { threadId, keys: new Set() };
    shownPromotions.set(assistant, shown);
  }
  if (shown.keys.has(key)) return false;
  shown.keys.add(key);
  return true;
}

function getPromotionFields(promotion: Promotion) {
  return {
    promotion_id: promotion.id,
    promotion_type: promotion.type,
    topic: promotion.topic,
  };
}

function PromotionView<Metadata>({
  assistant,
  messageId,
  promotion,
}: {
  assistant: Assistant<Metadata>;
  messageId: string;
  promotion: Promotion;
}) {
  useEffect(() => {
    const key = `${messageId}:${promotion.id}`;
    if (!markPromotionShown({ assistant, key })) return;
    assistant.track(
      { name: PROMOTION_SHOWN_EVENT, ...getPromotionFields(promotion) },
      { messageId }
    );
  }, [assistant, messageId, promotion]);
  return (
    <LinkScope
      kind="promotion"
      messageId={messageId}
      onOpen={() =>
        assistant.track(
          { name: PROMOTION_CLICKED_EVENT, ...getPromotionFields(promotion) },
          { messageId }
        )
      }
    >
      <PromotionBanner>
        <Text slot="title" textStyle="heading6" elementType="h3">
          {promotion.title}
        </Text>
        {promotion.text ? <Body>{promotion.text}</Body> : null}
        {promotion.url && isNavigableUrl(promotion.url) ? (
          <SafeLink slot="button" href={promotion.url} target={NEW_TAB_TARGET}>
            Learn more
          </SafeLink>
        ) : null}
      </PromotionBanner>
    </LinkScope>
  );
}

function SourcesDisclosure({
  messageId,
  sources,
}: {
  messageId: string;
  sources: readonly SourceLink[];
}) {
  return (
    <Disclosure>
      <DisclosureHeader>
        <DisclosureTrigger>
          <Body elementType="span">{SOURCES_LABEL}</Body>
        </DisclosureTrigger>
      </DisclosureHeader>
      <DisclosurePanel>
        <LinkScope kind="source" messageId={messageId}>
          <ul aria-label={SOURCES_LABEL} style={SOURCES_STYLE}>
            {sources.map((source) => (
              <li key={source.url}>
                <SafeLink href={source.url} target={NEW_TAB_TARGET}>
                  {source.title}
                </SafeLink>
              </li>
            ))}
          </ul>
        </LinkScope>
      </DisclosurePanel>
    </Disclosure>
  );
}
