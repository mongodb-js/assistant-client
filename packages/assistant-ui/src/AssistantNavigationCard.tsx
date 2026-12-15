import type { CSSProperties } from "react";
import { Body, Description } from "@via-ds/components";
import {
  isNavigationResult,
  type NavigationResult,
  type ToolCall,
} from "@mongodb-js/assistant-sdk";
import {
  AssistantToolCallCard,
  type ToolCallRendererProps,
} from "./AssistantToolCallCard.js";
import { SafeLink } from "./navigation.js";

const GROUP_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};
const OPTION_LIST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  margin: 0,
  paddingLeft: 20,
};

type NavigationLinks = Exclude<NavigationResult, { kind: "error" }>;

/** True when a tool's output is a navigation result with a link or choices to open. */
export function hasNavigationLinks(
  toolCall: ToolCall
): toolCall is ToolCall & { readonly output: NavigationLinks } {
  const { status, output } = toolCall;
  return (
    status === "succeeded" &&
    isNavigationResult(output) &&
    output.kind !== "error"
  );
}

/** The destination the model picked, once the navigation tool has given the user links. */
export function getNavigationDestination(
  toolCall: ToolCall
): string | undefined {
  const { input } = toolCall;
  if (
    !hasNavigationLinks(toolCall) ||
    typeof input !== "object" ||
    input === null ||
    !("destination" in input) ||
    typeof input.destination !== "string"
  ) {
    return undefined;
  }
  return input.destination;
}

/**
  Shows the link or choices a navigation tool returned. Clicks reach
  `onNavigate` as `tool`. The default for client tools; map other tools
  to it with `toolRenderers`. Until there are links, such as while the
  call waits for approval, it shows the default card.
 */
export function AssistantNavigationCard<Metadata>(
  props: ToolCallRendererProps<Metadata>
) {
  const { toolCall } = props;
  if (!hasNavigationLinks(toolCall)) {
    return <AssistantToolCallCard {...props} />;
  }

  const { output } = toolCall;
  if (output.kind === "link") {
    return (
      <div role="group" aria-label={output.title} style={GROUP_STYLE}>
        <SafeLink href={output.url}>{output.title}</SafeLink>
        {output.description ? (
          <Description>{output.description}</Description>
        ) : null}
      </div>
    );
  }
  return (
    <div role="group" aria-label={output.prompt} style={GROUP_STYLE}>
      <Body>{output.prompt}</Body>
      <ul style={OPTION_LIST_STYLE}>
        {output.options.map((option) => (
          <li key={option.id}>
            <SafeLink href={option.url}>{option.label}</SafeLink>
            {option.detail ? <Description>{option.detail}</Description> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
