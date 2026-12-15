import type { CSSProperties, ReactElement } from "react";
import {
  Button,
  Text,
  ToggleButton,
  Tooltip,
  TooltipRoot,
  TooltipTrigger,
} from "@via-ds/components";
import { FullScreenEnter, FullScreenExit, Trash } from "@via-ds/icons";
import type { Assistant } from "@mongodb-js/assistant-sdk";
import { ASSISTANT_NAME } from "./constants.js";
import { useAssistantSelector } from "./hooks.js";

const HEADER_HEIGHT = 48;
const CLEAR_CHAT_LABEL = "Clear chat";
const FULL_SCREEN_LABEL = "Full screen";
const ENTER_FULL_SCREEN_LABEL = "Enter full screen";
const EXIT_FULL_SCREEN_LABEL = "Exit full screen";
const HEADER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  minHeight: HEADER_HEIGHT,
  padding: "var(--via-space-200) var(--via-space-400)",
  borderBottom:
    "var(--via-border-width-025) solid var(--via-color-border-tertiary)",
};
const TITLE_STYLE: CSSProperties = { flex: 1 };

function WithTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <TooltipRoot side="bottom" align="center">
      <TooltipTrigger>{children}</TooltipTrigger>
      <Tooltip>{label}</Tooltip>
    </TooltipRoot>
  );
}

export function AssistantHeader<Metadata>({
  assistant,
  expanded,
  onExpandedChange,
  confirmClearChat,
}: {
  assistant: Assistant<Metadata>;
  expanded: boolean;
  /** Shows the expand toggle. */
  onExpandedChange?: (expanded: boolean) => void;
  confirmClearChat?: () => boolean | Promise<boolean>;
}) {
  const isEmpty = useAssistantSelector({
    assistant,
    select: ({ messages }) => messages.length === 0,
  });
  const clearChat = async () => {
    const { threadId } = assistant.getSnapshot();
    if (confirmClearChat && !(await confirmClearChat())) return;
    // The chat may have been cleared while the host was asking.
    if (assistant.getSnapshot().threadId !== threadId) return;
    assistant.newConversation();
  };
  return (
    <header style={HEADER_STYLE}>
      <div style={TITLE_STYLE}>
        <Text textStyle="heading5" elementType="h2">
          {ASSISTANT_NAME}
        </Text>
      </div>
      <WithTooltip label={CLEAR_CHAT_LABEL}>
        <Button
          variant="tertiary"
          aria-label={CLEAR_CHAT_LABEL}
          isDisabled={isEmpty}
          onPress={() => void clearChat()}
        >
          <Trash />
        </Button>
      </WithTooltip>
      {onExpandedChange ? (
        <WithTooltip
          label={expanded ? EXIT_FULL_SCREEN_LABEL : ENTER_FULL_SCREEN_LABEL}
        >
          <ToggleButton
            aria-label={FULL_SCREEN_LABEL}
            isSelected={expanded}
            onChange={onExpandedChange}
          >
            {expanded ? <FullScreenExit /> : <FullScreenEnter />}
          </ToggleButton>
        </WithTooltip>
      ) : null}
    </header>
  );
}
