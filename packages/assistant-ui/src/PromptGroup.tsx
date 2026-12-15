import { useId, type CSSProperties, type ReactNode } from "react";
import { Button, Description } from "@via-ds/components";

const ROW_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "center",
  gap: "var(--via-space-200)",
};
const COLUMN_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "stretch",
  gap: "var(--via-space-200)",
};
const GROUP_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--via-space-200)",
  alignSelf: "stretch",
};
const PROMPT_STYLE: CSSProperties = {
  justifyContent: "flex-start",
  textAlign: "start",
  fontWeight: "normal",
};

/** Suggested prompt buttons. Via has no prompt component yet. */
export function PromptGroup({
  label,
  isLabelVisible = false,
  orientation = "column",
  children,
}: {
  label: string;
  isLabelVisible?: boolean;
  orientation?: "row" | "column";
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div style={GROUP_STYLE}>
      {isLabelVisible ? <Description id={labelId}>{label}</Description> : null}
      <div
        role="group"
        aria-label={isLabelVisible ? undefined : label}
        aria-labelledby={isLabelVisible ? labelId : undefined}
        style={orientation === "row" ? ROW_STYLE : COLUMN_STYLE}
      >
        {children}
      </div>
    </div>
  );
}

export function PromptButton({
  isDisabled,
  onPress,
  children,
}: {
  isDisabled?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Button style={PROMPT_STYLE} isDisabled={isDisabled} onPress={onPress}>
      {children}
    </Button>
  );
}
