import { useMemo, useRef, type CSSProperties } from "react";
import {
  Banner,
  Disclaimer,
  InputBar,
  InputComposer,
  parseSkills,
} from "@via-ds/components";
import type { Assistant, AssistantStatus } from "@mongodb-js/assistant-sdk";
import type { ToolRenderers } from "./AssistantMessageView.js";
import { PendingApprovals } from "./PendingApprovals.js";
import { useSkillCommandMenu } from "./SkillCommandMenu.js";
import { CONVERSATION_FULL_MESSAGE, GUTTER, INPUT_LABEL } from "./constants.js";
import { useAssistantSelector, useAssistantSkills } from "./hooks.js";
import {
  LinkScope,
  NEW_TAB_TARGET,
  SafeLink,
  useLinkClickHandlers,
  type NavigationHandler,
} from "./navigation.js";

const DEFAULT_PLACEHOLDER = "Ask anything. Type / for skills.";
const AI_FAQ_URL = "https://www.mongodb.com/docs/generative-ai-faq/";
/** A new message ends a pending approval as interrupted, so it can be sent then too. */
const SENDABLE_STATUSES: readonly AssistantStatus[] = [
  "idle",
  "error",
  "awaiting-approval",
];
/** A `:skill[label]{id=…}` token the composer inserts, with any space on either side. */
const SKILL_DIRECTIVE_RE =
  /([ \t]?):skill\[(?:\\.|[^\]\\])*\](?:\{[^}]*\})?([ \t]?)/g;

const ONLY_HORIZONTAL_SPACE_RE = /^[ \t]*$/;
const LEADING_SPACE_RE = /^[ \t]+/;
const TRAILING_SPACE_RE = /[ \t]+$/;
const COMPOSER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: `0 ${GUTTER} var(--via-space-400)`,
};
const DISCLAIMER_STYLE: CSSProperties = { textAlign: "center" };

/**
  Removes skill tokens, leaving one space where a token sat between words.
  Spacing is trimmed only at an end of the text that a token starts or ends.
 */
function removeSkillDirectives(text: string): string {
  const tokens = [...text.matchAll(SKILL_DIRECTIVE_RE)];
  const firstToken = tokens.at(0);
  const lastToken = tokens.at(-1);
  if (!firstToken || !lastToken) return text;
  let result = text.replace(
    SKILL_DIRECTIVE_RE,
    (_, before: string, after: string) => before || after
  );
  const textBeforeTokens = text.slice(0, firstToken.index);
  const textAfterTokens = text.slice(lastToken.index + lastToken[0].length);
  if (ONLY_HORIZONTAL_SPACE_RE.test(textBeforeTokens)) {
    result = result.replace(LEADING_SPACE_RE, "");
  }
  if (ONLY_HORIZONTAL_SPACE_RE.test(textAfterTokens)) {
    result = result.replace(TRAILING_SPACE_RE, "");
  }
  return result;
}

export interface AssistantComposerProps<Metadata> {
  assistant: Assistant<Metadata>;
  placeholder?: string;
  toolRenderers?: ToolRenderers<Metadata>;
  onNavigate?: NavigationHandler;
}

/** Skill tokens are forced as skills; the transcript keeps them as written. */
function toMessage({ text }: { text: string }) {
  const skills = parseSkills(text).map(({ id }) => id);
  if (skills.length === 0) return { text };
  return {
    text: removeSkillDirectives(text),
    displayText: text,
    skills,
  };
}

/** Input with a `/` skill menu, stop, and bulk approvals. */
export function AssistantComposer<Metadata>({
  assistant,
  placeholder = DEFAULT_PLACEHOLDER,
  toolRenderers,
  onNavigate,
}: AssistantComposerProps<Metadata>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const linkClickHandlers = useLinkClickHandlers({ assistant, onNavigate });
  const status = useAssistantSelector({
    assistant,
    select: ({ status }) => status,
  });
  const conversationFull = useAssistantSelector({
    assistant,
    select: ({ conversationFull }) => conversationFull,
  });
  const { skills, isLoading } = useAssistantSkills({ assistant });
  // Stop shows while a turn runs. A message can normally end a pending
  // approval, but a full conversation can't send, so that turn keeps Stop.
  const isStreaming =
    !SENDABLE_STATUSES.includes(status) ||
    (conversationFull && status === "awaiting-approval");
  const commands = useMemo(
    () =>
      skills.map(({ name, description, url }) => ({
        id: name,
        label: name,
        description,
        source: url,
      })),
    [skills]
  );
  const skillMenu = useSkillCommandMenu({
    containerRef,
    commands,
    isLoading,
  });

  return (
    <div ref={containerRef} {...linkClickHandlers} style={COMPOSER_STYLE}>
      <PendingApprovals assistant={assistant} toolRenderers={toolRenderers} />
      {conversationFull ? (
        <Banner variant="warning">{CONVERSATION_FULL_MESSAGE}</Banner>
      ) : null}
      <InputComposer
        onSubmit={({ text }) => void assistant.sendMessage(toMessage({ text }))}
        isStreaming={isStreaming}
        isDisabled={conversationFull && !isStreaming}
        onStop={() => assistant.stop()}
      >
        <InputBar aria-label={INPUT_LABEL} placeholder={placeholder} />
        {skillMenu.menu}
        <Disclaimer
          slot="disclaimer"
          elementType="div"
          style={DISCLAIMER_STYLE}
        >
          <LinkScope kind="disclaimer">
            Review answers for accuracy. See our{" "}
            <SafeLink href={AI_FAQ_URL} target={NEW_TAB_TARGET}>
              AI and data usage FAQ
            </SafeLink>
          </LinkScope>
        </Disclaimer>
      </InputComposer>
      {skillMenu.tooltip}
    </div>
  );
}
