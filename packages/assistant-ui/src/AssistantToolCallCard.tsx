import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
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
  ToolCall as ViaToolCall,
  ToolCallContent,
  ToolCallHeader,
  ToolCallStatus as ViaToolCallStatus,
} from "@via-ds/components";
import type {
  ApprovalDecision,
  AssistantMessage,
  ToolCall,
  ToolCallStatus,
} from "@mongodb-js/assistant-sdk";

/**
  Build custom cards on Via's ToolCall and ActionCard so they match the
  built-in card, which AssistantChat shows for tools without a renderer.
 */
export interface ToolCallRendererProps<Metadata = unknown> {
  toolCall: ToolCall;
  /** The assistant message the call belongs to. */
  message: AssistantMessage<Metadata>;
  /** Acts only while `toolCall.status` is 'pending-approval'. */
  onApprovalDecision: (decision: ApprovalDecision) => void;
}

const VIA_STATUS: Record<ToolCallStatus, ViaToolCallStatus> = {
  "pending-approval": ViaToolCallStatus.InProgress,
  running: ViaToolCallStatus.InProgress,
  succeeded: ViaToolCallStatus.Completed,
  failed: ViaToolCallStatus.Failed,
  rejected: ViaToolCallStatus.Completed,
  cancelled: ViaToolCallStatus.Completed,
};

/** Precedes the tool name. Via labels in-progress and failed calls itself. */
const STATUS_PREFIX: Partial<Record<ToolCallStatus, string>> = {
  succeeded: "Ran",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

const AWAITING_APPROVAL_LABEL = "Awaiting approval…";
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

function ToolCallDetails({ toolCall }: { toolCall: ToolCall }) {
  return (
    <>
      {toolCall.input !== undefined ? (
        <CodeSection label="Request" value={toolCall.input} />
      ) : null}
      {toolCall.output !== undefined ? (
        <CodeSection label="Response" value={toolCall.output} />
      ) : null}
    </>
  );
}

function hasDetails(toolCall: ToolCall): boolean {
  return toolCall.input !== undefined || toolCall.output !== undefined;
}

function serverSuffix({ serverName }: ToolCall): string {
  return serverName ? ` on ${serverName}` : "";
}

/** Asks before a gated call runs, with its request open for review. */
function ToolCallApprovalCard({
  toolCall,
  onApprovalDecision,
}: Pick<ToolCallRendererProps, "toolCall" | "onApprovalDecision">) {
  const isCollapsible = hasDetails(toolCall);
  const [isExpanded, setIsExpanded] = useState(true);
  return (
    <ActionCard
      aria-label={`Approval for ${toolCall.name}`}
      isCollapsible={isCollapsible}
      isExpanded={isExpanded}
      onExpandedChange={setIsExpanded}
    >
      <ActionCardHeader toggleLabel={`Details for ${toolCall.name}`}>
        <Text textStyle="heading6" elementType="h3">
          {`Run ${toolCall.name}${serverSuffix(toolCall)}?`}
        </Text>
        {toolCall.approval?.message ? (
          <Description>{toolCall.approval.message}</Description>
        ) : null}
      </ActionCardHeader>
      {isCollapsible ? (
        <ActionCardContent>
          {isExpanded ? <ToolCallDetails toolCall={toolCall} /> : null}
        </ActionCardContent>
      ) : null}
      <ActionCardFooter>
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
      </ActionCardFooter>
    </ActionCard>
  );
}

/** Shows a call's progress. Failed calls open to their error. */
function ToolCallProgress({
  toolCall,
  headerRef,
}: {
  toolCall: ToolCall;
  headerRef: RefObject<HTMLButtonElement>;
}) {
  const { status } = toolCall;
  const isFailed = status === "failed";
  const [isExpanded, setIsExpanded] = useState(isFailed);
  useEffect(() => setIsExpanded(isFailed), [isFailed]);

  const prefix = STATUS_PREFIX[status];
  return (
    <ViaToolCall
      status={VIA_STATUS[status]}
      isExpanded={isExpanded}
      onExpandedChange={setIsExpanded}
      isDisabled={!hasDetails(toolCall) && !toolCall.error}
    >
      <ToolCallHeader
        ref={headerRef}
        runningLabel={
          status === "pending-approval" ? AWAITING_APPROVAL_LABEL : undefined
        }
      >
        {prefix ? `${prefix} ` : null}
        <Text textStyle="inlineCode">{toolCall.name}</Text>
        {serverSuffix(toolCall)}
      </ToolCallHeader>
      <ToolCallContent>
        {isExpanded ? (
          <>
            {toolCall.error ? (
              <Banner variant="error">{toolCall.error}</Banner>
            ) : null}
            <ToolCallDetails toolCall={toolCall} />
          </>
        ) : null}
      </ToolCallContent>
    </ViaToolCall>
  );
}

/**
  Shows progress on Via's ToolCall. A gated call also gets an ActionCard
  to approve it, which goes away once decided.
 */
export function AssistantToolCallCard<Metadata>({
  toolCall,
  onApprovalDecision,
}: ToolCallRendererProps<Metadata>) {
  const headerRef = useRef<HTMLButtonElement>(null);
  // The card unmounts once decided, so move focus to the call's header.
  const decide = (decision: ApprovalDecision) => {
    onApprovalDecision(decision);
    headerRef.current?.focus();
  };
  return (
    <article aria-label={`Tool call: ${toolCall.name}`}>
      <ToolCallProgress toolCall={toolCall} headerRef={headerRef} />
      {toolCall.status === "pending-approval" ? (
        <ToolCallApprovalCard toolCall={toolCall} onApprovalDecision={decide} />
      ) : null}
    </article>
  );
}
