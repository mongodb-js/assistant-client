import type { CSSProperties } from "react";
import { Body, Button } from "@via-ds/components";
import type {
  ApprovalDecision,
  Assistant,
  AssistantSnapshot,
  ToolCall,
} from "@mongodb-js/assistant-sdk";
import {
  getCustomRenderer,
  type ToolRenderers,
} from "./AssistantMessageView.js";
import { useAssistantSelector } from "./hooks.js";

const MIN_BULK_APPROVALS = 2;
export const PENDING_APPROVALS_LABEL = "Pending approvals";
const REGION_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "var(--via-space-200) var(--via-space-400)",
  borderTop:
    "var(--via-border-width-025) solid var(--via-color-border-secondary)",
  background: "var(--via-color-background-secondary)",
};
const LABEL_STYLE: CSSProperties = { flex: 1 };

/**
  Decides every pending call at once when there are several. Calls with
  a custom card are left to it, since the card may gate its approval,
  as with a sign-in.
 */
export function PendingApprovals<Metadata>({
  assistant,
  toolRenderers,
}: {
  assistant: Assistant<Metadata>;
  toolRenderers?: ToolRenderers<Metadata>;
}) {
  const hasDefaultCard = ({ name }: ToolCall) =>
    !getCustomRenderer({ toolRenderers, name });
  const pending = ({ pendingApprovals }: AssistantSnapshot<Metadata>) =>
    pendingApprovals.filter(hasDefaultCard);
  // Selectors must not return new arrays, so the count and names are read separately.
  const pendingCount = useAssistantSelector({
    assistant,
    select: (snapshot) => pending(snapshot).length,
  });
  const pendingNames = useAssistantSelector({
    assistant,
    select: (snapshot) =>
      pending(snapshot)
        .map(({ name }) => name)
        .join(", "),
  });
  if (pendingCount < MIN_BULK_APPROVALS) return null;
  const decideAll = (decision: ApprovalDecision) =>
    pending(assistant.getSnapshot()).forEach(({ id }) =>
      assistant.respondToApproval(id, decision)
    );
  return (
    <div
      role="region"
      aria-label={PENDING_APPROVALS_LABEL}
      style={REGION_STYLE}
    >
      <div style={LABEL_STYLE}>
        <Body>
          {pendingCount} actions need your approval: {pendingNames}
        </Body>
      </div>
      <Button size="small" onPress={() => decideAll({ type: "reject" })}>
        Reject all
      </Button>
      <Button
        size="small"
        variant="primary"
        onPress={() => decideAll({ type: "approve" })}
      >
        Approve all
      </Button>
    </div>
  );
}
