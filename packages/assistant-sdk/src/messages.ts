export type PromptSource =
  | "typed"
  | "suggested"
  | "follow-up"
  | "skill"
  | "entry-point";

export interface SourceLink {
  readonly url: string;
  readonly title: string;
}

export interface Promotion {
  /** Stable key for click attribution. */
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly text?: string;
  readonly url?: string;
  readonly topic?: string;
}

export interface VerifiedAnswer {
  readonly id: string;
  /** ISO 8601. */
  readonly updatedAt?: string;
}

export type ToolSource = "client" | "client-mcp";

export type ApprovalDecision =
  | { type: "approve" }
  /** `reason` is sent to the model, e.g. why it should not retry. */
  | { type: "reject"; reason?: string };

export type ToolCallStatus =
  | "pending-approval"
  | "running"
  | "succeeded"
  | "failed"
  | "rejected"
  | "cancelled";

export type FinishedToolCallStatus = Exclude<
  ToolCallStatus,
  "pending-approval" | "running"
>;

export interface ToolCallResult {
  status: FinishedToolCallStatus;
  output?: unknown;
  error?: string;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly source: ToolSource;
  readonly serverName?: string;
  /** Set once the model finishes the call. */
  readonly input: unknown;
  readonly status: ToolCallStatus;
  readonly approval?: {
    readonly kind: "policy";
    readonly message?: string;
  };
  readonly output?: unknown;
  readonly error?: string;
}

export interface MessageConfirmation {
  readonly message: string;
  /** The message is sent only once approved. */
  readonly status: "pending" | "approved" | "rejected";
}

export type MessagePart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool-call"; readonly toolCall: ToolCall }
  | {
      readonly type: "skill";
      readonly name: string;
      readonly url?: string;
      readonly status: "running" | "complete";
    };

export interface AssistantMessage<Metadata = unknown> {
  readonly id: string;
  readonly role: "user" | "assistant";
  /** ISO 8601. */
  readonly createdAt: string;
  readonly status: "streaming" | "complete" | "stopped" | "failed";
  readonly parts: readonly MessagePart[];
  /**
    True while answer text arrives. Set only while streaming, so a pause
    between output items, such as a server-side search, reads as thinking.
   */
  readonly isWritingText?: boolean;
  /** Key for feedback. */
  readonly responseId?: string;
  readonly displayText?: string;
  readonly source?: PromptSource;
  readonly sources: readonly SourceLink[];
  readonly promotions: readonly Promotion[];
  readonly verifiedAnswer?: VerifiedAnswer;
  /** Empty until the backend returns follow-up prompts. */
  readonly followUps: readonly string[];
  readonly feedback?: {
    readonly rating: boolean;
    readonly hasComment: boolean;
  };
  /** Set on a user message sent with `SendMessageInput.confirmation`. */
  readonly confirmation?: MessageConfirmation;
  /** From `SendMessageInput.metadata` or `PreparedTurn.metadata`. Never sent to the backend. */
  readonly metadata?: Metadata;
}

export function getMessageText<Metadata>(
  message: AssistantMessage<Metadata>
): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n\n");
}

export function getToolCalls<Metadata>(
  message: AssistantMessage<Metadata>
): ToolCall[] {
  return message.parts.flatMap((part) =>
    part.type === "tool-call" ? [part.toolCall] : []
  );
}
