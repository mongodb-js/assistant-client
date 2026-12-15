import { useState } from "react";
import {
  Description,
  MessageActions,
  MessageCopyAction,
  MessageFeedback,
  MessageFeedbackStatus,
  MessageRating,
  MessageRatingValue,
  MessageRetryAction,
  Toolbar,
} from "@via-ds/components";
import {
  AssistantError,
  getMessageText,
  MAX_FEEDBACK_COMMENT_LENGTH,
  type Assistant,
  type AssistantMessage,
  type Feedback,
} from "@mongodb-js/assistant-sdk";
import { ITEM_COPIED_EVENT } from "./constants.js";
import { ERROR_MESSAGES } from "./errorMessages.js";

const FEEDBACK_ERROR = "Feedback could not be sent.";

function toFeedbackErrorMessage(error: unknown): string {
  return error instanceof AssistantError
    ? ERROR_MESSAGES[error.code]
    : FEEDBACK_ERROR;
}

function toRatingValue(rating?: boolean): MessageRatingValue | undefined {
  if (rating === undefined) return undefined;
  return rating ? MessageRatingValue.Helpful : MessageRatingValue.NotHelpful;
}

function getFeedbackStatus({
  isSubmitted,
  isSubmitting,
  hasError,
}: {
  isSubmitted: boolean;
  isSubmitting: boolean;
  hasError: boolean;
}): MessageFeedbackStatus {
  if (isSubmitted) return MessageFeedbackStatus.Submitted;
  if (isSubmitting) return MessageFeedbackStatus.Pending;
  if (hasError) return MessageFeedbackStatus.Error;
  return MessageFeedbackStatus.Editing;
}

/**
  Copy, retry, and feedback actions for a finished answer. Each message takes
  one feedback submission: Helpful sends right away, and Not helpful opens an
  optional comment that sends when the user submits or skips it. A sent rating
  stays selected and ignores further presses, and feedback sent here shows a
  submitted confirmation.
 */
export function AssistantMessageActions<Metadata>({
  assistant,
  message,
  onRetry,
}: {
  assistant: Assistant<Metadata>;
  message: AssistantMessage<Metadata>;
  onRetry?: () => void;
}) {
  const [isCommentOpen, setIsCommentOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState<Feedback>();
  const [feedbackError, setFeedbackError] = useState<string>();
  const [wasSentHere, setWasSentHere] = useState(false);
  const isSubmitting = submitting !== undefined;
  const isSubmitted = message.feedback !== undefined;
  const showFeedback = isCommentOpen || (wasSentHere && isSubmitted);
  const canRate = message.status !== "streaming" && Boolean(message.responseId);
  const text = getMessageText(message);
  // Show the sent or in-flight rating, else Not helpful while its comment form is open.
  const ratingValue =
    toRatingValue((message.feedback ?? submitting)?.rating) ??
    (isCommentOpen ? MessageRatingValue.NotHelpful : null);

  const submit = (feedback: Feedback) => {
    if (isSubmitting) return;
    setSubmitting(feedback);
    setFeedbackError(undefined);
    assistant
      .submitFeedback(message.id, feedback)
      .then(() => setWasSentHere(true))
      .catch((error: unknown) =>
        setFeedbackError(toFeedbackErrorMessage(error))
      )
      .finally(() => setSubmitting(undefined));
  };

  return (
    <MessageActions>
      <Toolbar aria-label="Message actions">
        {text ? (
          <MessageCopyAction
            label="Copy message"
            text={text}
            onCopy={() =>
              assistant.track(
                { name: ITEM_COPIED_EVENT, item_copied: "message" },
                { messageId: message.id }
              )
            }
          />
        ) : null}
        {onRetry ? <MessageRetryAction onPress={onRetry} /> : null}
        {canRate ? (
          <MessageRating
            value={ratingValue}
            onChange={(value) => {
              if (isSubmitted || isSubmitting) return;
              setFeedbackError(undefined);
              setIsCommentOpen(value === MessageRatingValue.NotHelpful);
              if (value === MessageRatingValue.Helpful) {
                submit({ rating: true });
              }
            }}
          />
        ) : null}
      </Toolbar>
      {showFeedback ? (
        <MessageFeedback
          label="What could be better?"
          placeholder="What could be better? (optional)"
          submitLabel="Send feedback"
          dismissLabel="Skip"
          value={comment}
          onChange={(value) =>
            setComment(value.slice(0, MAX_FEEDBACK_COMMENT_LENGTH))
          }
          onSubmit={(value) =>
            submit({ rating: false, comment: value.trim() || undefined })
          }
          onDismiss={() => submit({ rating: false })}
          status={getFeedbackStatus({
            isSubmitted,
            isSubmitting,
            hasError: feedbackError !== undefined,
          })}
          errorMessage={feedbackError}
        />
      ) : null}
      {feedbackError && !isCommentOpen ? (
        <Description>{feedbackError}</Description>
      ) : null}
    </MessageActions>
  );
}
