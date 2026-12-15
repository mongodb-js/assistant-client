import { describe, expectTypeOf, it } from "vitest";
import {
  createAssistant,
  createAssistantClient,
  createNavigationTool,
  type Assistant,
  type AssistantClient,
  type AssistantTool,
  type SerializedConversation,
} from "./index.js";

interface CompassMetadata {
  connectionInfo: { id: string; name: string } | null;
}

interface OtherMetadata {
  other: number;
}

type MetadataOf<T> = T extends Assistant<infer Metadata> ? Metadata : never;

declare const client: AssistantClient;
declare const compassClient: AssistantClient<CompassMetadata>;
declare const saved: SerializedConversation<CompassMetadata>;
declare const compassTool: AssistantTool<
  { connectionString: string },
  { ok: boolean },
  CompassMetadata
>;
declare const otherTool: AssistantTool<
  { connectionString: string },
  { ok: boolean },
  OtherMetadata
>;
declare const agnosticTool: AssistantTool<{ query: string }, { ok: boolean }>;

const navigationTool = createNavigationTool({
  destinations: { home: "Home" },
  resolve: async () => ({ kind: "error", reason: "unused" }),
});

describe("Metadata typing", () => {
  it("infers Metadata from the client", () => {
    const assistant = createAssistant({ client: compassClient });
    expectTypeOf(assistant).toEqualTypeOf<Assistant<CompassMetadata>>();
  });

  it("types onEvent's messageMetadata from the client", () => {
    createAssistantClient<CompassMetadata>({
      surface: "compass",
      onEvent: (_event, { messageMetadata }) => {
        expectTypeOf(messageMetadata).toEqualTypeOf<
          CompassMetadata | undefined
        >();
      },
    });
  });

  it("accepts typed, agnostic, and built-in tools in one turn", () => {
    createAssistant({
      client: compassClient,
      prepareTurn: () => ({
        tools: [compassTool, agnosticTool, navigationTool],
        metadata: { connectionInfo: null },
      }),
    });
  });

  it("rejects a tool typed with another Metadata", () => {
    createAssistant({
      client: compassClient,
      // @ts-expect-error otherTool reads OtherMetadata
      prepareTurn: () => ({ tools: [otherTool] }),
    });
  });

  it("rejects turn metadata that does not match the client", () => {
    createAssistant({
      client: compassClient,
      // @ts-expect-error metadata does not match CompassMetadata
      prepareTurn: () => ({ metadata: { other: 1 } }),
    });
  });

  it("infers Metadata from initialState and from exportState", () => {
    const restored = createAssistant({ client, initialState: saved });
    expectTypeOf<
      MetadataOf<typeof restored>
    >().toEqualTypeOf<CompassMetadata>();

    const roundTripped = createAssistant({
      client,
      initialState: restored.exportState(),
    });
    expectTypeOf<
      MetadataOf<typeof roundTripped>
    >().toEqualTypeOf<CompassMetadata>();
  });

  it("does not infer Metadata from tools", () => {
    const assistant = createAssistant({
      client,
      prepareTurn: () => ({ tools: [compassTool] }),
    });
    expectTypeOf<MetadataOf<typeof assistant>>().toBeUnknown();
  });

  it("checks metadata passed to sendMessage", () => {
    const assistant = createAssistant({ client: compassClient });
    void assistant.sendMessage({
      text: "hi",
      metadata: { connectionInfo: null },
    });
    // @ts-expect-error metadata does not match CompassMetadata
    void assistant.sendMessage({ text: "hi", metadata: { other: 1 } });
  });

  it("fits a client without Metadata to a typed assistant", () => {
    const assistant = createAssistant<CompassMetadata>({ client });
    expectTypeOf(assistant).toEqualTypeOf<Assistant<CompassMetadata>>();
  });

  it("fits a typed assistant to a bare Assistant parameter", () => {
    const assistant = createAssistant({ client: compassClient });
    expectTypeOf(assistant).toMatchTypeOf<Assistant>();
  });
});
