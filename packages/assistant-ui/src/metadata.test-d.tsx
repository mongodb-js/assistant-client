import { describe, it } from "vitest";
import type { Assistant } from "@mongodb-js/assistant-sdk";
import { AssistantChat, type ToolCallRendererProps } from "./index.js";

interface CompassMetadata {
  connectionInfo: { id: string; name: string } | null;
}

interface OtherMetadata {
  other: number;
}

declare const compassAssistant: Assistant<CompassMetadata>;
declare const untypedAssistant: Assistant;

const CompassCard = ({ message }: ToolCallRendererProps<CompassMetadata>) =>
  message.metadata?.connectionInfo?.name;
const OtherCard = ({ message }: ToolCallRendererProps<OtherMetadata>) =>
  message.metadata?.other;
const AgnosticCard = ({ toolCall }: ToolCallRendererProps) => toolCall.name;

describe("Metadata typing", () => {
  it("accepts typed and agnostic renderers on a typed assistant", () => {
    void (
      <AssistantChat
        assistant={compassAssistant}
        toolRenderers={{ debug: CompassCard, other: AgnosticCard }}
      />
    );
  });

  it("rejects a renderer typed with another Metadata", () => {
    void (
      <AssistantChat
        // @ts-expect-error OtherCard reads OtherMetadata
        assistant={compassAssistant}
        toolRenderers={{ debug: OtherCard }}
      />
    );
  });

  it("rejects a typed renderer on an assistant without Metadata", () => {
    void (
      <AssistantChat
        // @ts-expect-error CompassCard reads CompassMetadata
        assistant={untypedAssistant}
        toolRenderers={{ debug: CompassCard }}
      />
    );
  });
});
