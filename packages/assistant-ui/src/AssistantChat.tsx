import { useState, type CSSProperties, type ReactNode } from "react";
import { ThemeProvider, useColorScheme } from "@via-ds/components";
import type { Assistant } from "@mongodb-js/assistant-sdk";
import { AssistantComposer } from "./AssistantComposer.js";
import { AssistantHeader } from "./AssistantHeader.js";
import {
  AssistantMessageFeed,
  type EmptyState,
  type StarterPrompt,
} from "./AssistantMessageFeed.js";
import type { ToolRenderers } from "./AssistantMessageView.js";
import { ASSISTANT_NAME, GUTTER, GUTTER_PROPERTY } from "./constants.js";
import { useAssistantSelector } from "./hooks.js";
import type { NavigationHandler } from "./navigation.js";

const EXPANDED_MAX_WIDTH = 800;
const DEFAULT_GUTTER = "var(--via-space-400)";
const EXPANDED_GUTTER = `max(${DEFAULT_GUTTER}, calc((100% - ${EXPANDED_MAX_WIDTH}px) / 2))`;
type BodyStyle = CSSProperties & Record<typeof GUTTER_PROPERTY, string>;
const SECTION_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  width: "100%",
  height: "100%",
  minHeight: 0,
  fontFamily: "var(--via-font-family-body)",
  color: "var(--via-color-text-primary)",
  background: "var(--via-color-background-primary)",
};
const BODY_STYLE: BodyStyle = {
  flex: 1,
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
  width: "100%",
  [GUTTER_PROPERTY]: DEFAULT_GUTTER,
};
const EXPANDED_BODY_STYLE: BodyStyle = {
  ...BODY_STYLE,
  [GUTTER_PROPERTY]: EXPANDED_GUTTER,
};
/** Fullscreen centers the empty state and composer together. */
const EXPANDED_EMPTY_BODY_STYLE: BodyStyle = {
  ...EXPANDED_BODY_STYLE,
  justifyContent: "center",
};
const BANNER_STYLE: CSSProperties = {
  padding: `var(--via-space-200) ${GUTTER} 0`,
};

function getBodyStyle({
  expanded,
  isEmpty,
}: {
  expanded: boolean;
  isEmpty: boolean;
}): BodyStyle {
  if (!expanded) return BODY_STYLE;
  return isEmpty ? EXPANDED_EMPTY_BODY_STYLE : EXPANDED_BODY_STYLE;
}

function toColorScheme(darkMode?: boolean) {
  if (darkMode === undefined) return undefined;
  return darkMode ? "dark" : "light";
}

export interface AssistantChatProps<Metadata = unknown> {
  assistant: Assistant<Metadata>;
  starterPrompts?: readonly StarterPrompt[];
  emptyState?: EmptyState;
  /** Shown above the conversation, such as a sign-in state or a non-genuine MongoDB warning. */
  banner?: ReactNode;
  /** Omit to let the chat track it. */
  expanded?: boolean;
  /** Omit to hide the expand toggle. */
  onExpandedChange?: (expanded: boolean) => void;
  /** Return true when the host handled the navigation. */
  onNavigate?: NavigationHandler;
  /** Asked before Clear chat starts a new conversation; resolve false to keep it. */
  confirmClearChat?: () => boolean | Promise<boolean>;
  /** Keyed by ToolCall.name. Calls without a renderer use the default card. */
  toolRenderers?: ToolRenderers<Metadata>;
  placeholder?: string;
  /** Default: inherit from the Via provider. */
  darkMode?: boolean;
  className?: string;
}

/**
  Fills its container; the host provides the drawer, modal, or
  fullscreen shell and the root `ViaProvider`. Keep it mounted in the
  same place when the shell changes, so the draft and scroll position
  survive.
 */
export function AssistantChat<Metadata = unknown>({
  darkMode,
  ...props
}: AssistantChatProps<Metadata>) {
  return (
    <ThemeProvider colorScheme={toColorScheme(darkMode)}>
      <AssistantChatLayout {...props} />
    </ThemeProvider>
  );
}

/** Separate from `AssistantChat` so `useColorScheme` reads its `ThemeProvider`. */
function AssistantChatLayout<Metadata>({
  assistant,
  starterPrompts,
  emptyState,
  banner,
  expanded: controlledExpanded,
  onExpandedChange,
  onNavigate,
  confirmClearChat,
  toolRenderers,
  placeholder,
  className,
}: Omit<AssistantChatProps<Metadata>, "darkMode">) {
  const { colorSchemeClass } = useColorScheme();
  const classNames = [colorSchemeClass, className].filter(Boolean).join(" ");
  const [ownExpanded, setOwnExpanded] = useState(false);
  const expanded = controlledExpanded ?? ownExpanded;
  const isEmpty = useAssistantSelector({
    assistant,
    select: ({ messages }) => messages.length === 0,
  });
  const toggleExpanded = onExpandedChange
    ? (next: boolean) => {
        assistant.track({
          name: "Assistant Fullscreen Toggled",
          expanded: next,
        });
        setOwnExpanded(next);
        onExpandedChange(next);
      }
    : undefined;

  return (
    <section
      aria-label={ASSISTANT_NAME}
      data-expanded={expanded}
      className={classNames || undefined}
      style={SECTION_STYLE}
    >
      <AssistantHeader
        assistant={assistant}
        expanded={expanded}
        onExpandedChange={toggleExpanded}
        confirmClearChat={confirmClearChat}
      />
      <div style={getBodyStyle({ expanded, isEmpty })}>
        {banner ? <div style={BANNER_STYLE}>{banner}</div> : null}
        <AssistantMessageFeed
          assistant={assistant}
          starterPrompts={starterPrompts}
          emptyState={emptyState}
          centerEmptyState={expanded}
          onNavigate={onNavigate}
          toolRenderers={toolRenderers}
        />
        <AssistantComposer
          assistant={assistant}
          placeholder={placeholder}
          toolRenderers={toolRenderers}
          onNavigate={onNavigate}
        />
      </div>
    </section>
  );
}
