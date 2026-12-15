import { useEffect, useState, type CSSProperties } from "react";
import {
  ActionCard,
  ActionCardContent,
  ActionCardFooter,
  ActionCardHeader,
  Banner,
  Button,
  CodeBlock,
  CodeSnippet,
  Description,
  Text,
} from "@via-ds/components";
import type {
  ApprovalDecision,
  AssistantMessage,
  ToolCall,
  ToolCallStatus,
} from "@mongodb-js/assistant-sdk";

/** Build custom cards on Via's ActionCard so they match the default one. */
export interface ToolCallRendererProps<Metadata = unknown> {
  toolCall: ToolCall;
  /** The assistant message the call belongs to. */
  message: AssistantMessage<Metadata>;
  /** Acts only while `toolCall.status` is 'pending-approval'. */
  onApprovalDecision: (decision: ApprovalDecision) => void;
}

const STATUS_LABEL: Record<ToolCallStatus, string> = {
  "pending-approval": "Needs your approval",
  running: "Running…",
  succeeded: "Done",
  failed: "Failed",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

const JSON_INDENT = 2;
/** Caps how much of a tool call's request/response renders, to protect the page from huge outputs. */
const MAX_CODE_SECTION_LENGTH = 20_000;
const SECTION_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};
export const CARD_ACTIONS_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
};

function truncate(text: string): string {
  return text.length > MAX_CODE_SECTION_LENGTH
    ? `${text.slice(0, MAX_CODE_SECTION_LENGTH)}\n… truncated`
    : text;
}

function CodeSection({ label, value }: { label: string; value: unknown }) {
  const isText = typeof value === "string";
  const text = truncate(
    isText ? value : JSON.stringify(value, null, JSON_INDENT) ?? "null"
  );
  return (
    <div style={SECTION_STYLE}>
      <Text textStyle="heading6" elementType="h4">
        {label}
      </Text>
      <CodeBlock language={isText ? "none" : "json"}>
        <CodeSnippet>{text}</CodeSnippet>
      </CodeBlock>
    </div>
  );
}

function isExpandedByDefault({ status }: ToolCall): boolean {
  return status === "pending-approval" || status === "failed";
}

/** Shows the request and response when expanded. Successful runs start collapsed. */
export function AssistantToolCallCard<Metadata>({
  toolCall,
  onApprovalDecision,
}: ToolCallRendererProps<Metadata>) {
  const shouldExpand = isExpandedByDefault(toolCall);
  const [isExpanded, setIsExpanded] = useState(shouldExpand);
  // Re-sync with the status, such as collapsing once an approved call succeeds.
  useEffect(() => setIsExpanded(shouldExpand), [shouldExpand]);

  const isPending = toolCall.status === "pending-approval";
  const hasDetails =
    toolCall.input !== undefined || toolCall.output !== undefined;
  const statusText =
    (isPending && toolCall.approval?.message) || STATUS_LABEL[toolCall.status];

  return (
    <ActionCard
      aria-label={`Tool call: ${toolCall.name}`}
      isCollapsible={hasDetails}
      isExpanded={isExpanded}
      onExpandedChange={setIsExpanded}
    >
      <ActionCardHeader toggleLabel={`Details for ${toolCall.name}`}>
        <Text textStyle="heading6" elementType="h3">
          {toolCall.name}
        </Text>
        <Description>
          {[toolCall.serverName, statusText].filter(Boolean).join(" · ")}
        </Description>
      </ActionCardHeader>
      {hasDetails && isExpanded ? (
        <ActionCardContent>
          {toolCall.input !== undefined ? (
            <CodeSection label="Request" value={toolCall.input} />
          ) : null}
          {toolCall.output !== undefined ? (
            <CodeSection label="Response" value={toolCall.output} />
          ) : null}
        </ActionCardContent>
      ) : null}
      {isPending || toolCall.error ? (
        <ActionCardFooter>
          {toolCall.error ? (
            <Banner variant="error">{toolCall.error}</Banner>
          ) : null}
          {isPending ? (
            <div style={CARD_ACTIONS_STYLE}>
              <Button onPress={() => onApprovalDecision({ type: "reject" })}>
                Reject
              </Button>
              <Button
                variant="primary"
                onPress={() => onApprovalDecision({ type: "approve" })}
              >
                Run
              </Button>
            </div>
          ) : null}
        </ActionCardFooter>
      ) : null}
    </ActionCard>
  );
}
