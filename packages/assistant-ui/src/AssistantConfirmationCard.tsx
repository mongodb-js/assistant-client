import {
  ActionCard,
  ActionCardFooter,
  ActionCardHeader,
  Button,
  Description,
  Text,
} from "@via-ds/components";
import type {
  Assistant,
  AssistantMessage,
  MessageConfirmation,
} from "@mongodb-js/assistant-sdk";
import { CARD_ACTIONS_STYLE } from "./AssistantToolCallCard.js";

const STATUS_LABEL: Record<MessageConfirmation["status"], string> = {
  pending: "Needs your approval before it is sent",
  approved: "Sent",
  rejected: "Not sent",
};

/** Asks the user to approve sending a message, such as one that shares query data. */
export function AssistantConfirmationCard<Metadata>({
  assistant,
  message,
  confirmation,
}: {
  assistant: Assistant<Metadata>;
  message: AssistantMessage<Metadata>;
  confirmation: MessageConfirmation;
}) {
  const decide = (type: "approve" | "reject") =>
    assistant.respondToApproval(message.id, { type });
  return (
    <ActionCard aria-label="Confirm sending this message" isCollapsible={false}>
      <ActionCardHeader>
        <Text textStyle="heading6" elementType="h3">
          {confirmation.message}
        </Text>
        <Description>{STATUS_LABEL[confirmation.status]}</Description>
      </ActionCardHeader>
      {confirmation.status === "pending" ? (
        <ActionCardFooter>
          <div style={CARD_ACTIONS_STYLE}>
            <Button onPress={() => decide("reject")}>Don't send</Button>
            <Button variant="primary" onPress={() => decide("approve")}>
              Send
            </Button>
          </div>
        </ActionCardFooter>
      ) : null}
    </ActionCard>
  );
}
