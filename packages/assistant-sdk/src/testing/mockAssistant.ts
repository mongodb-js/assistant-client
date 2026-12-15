import {
  createAssistant,
  type Assistant,
  type AssistantOptions,
} from "../assistant.js";
import { createAssistantClient } from "../client.js";
import type { AssistantEvent } from "../events.js";
import {
  createFakeAssistantServer,
  type FakeAssistantServer,
  type FakeAssistantServerOptions,
} from "./fakeAssistantServer.js";

export type MockAssistantOptions<Metadata = unknown> =
  FakeAssistantServerOptions & Omit<AssistantOptions<Metadata>, "client">;

export interface MockAssistant<Metadata = unknown> {
  assistant: Assistant<Metadata>;
  server: FakeAssistantServer;
  /** Every event the client emitted, in order. */
  events: AssistantEvent[];
}

/** A real Assistant over an in-memory server, for UI work and tests. */
export function createMockAssistant<Metadata = unknown>({
  respond,
  skillCatalog,
  eventDelayMs,
  failWith,
  ...options
}: MockAssistantOptions<Metadata>): MockAssistant<Metadata> {
  const server = createFakeAssistantServer({
    respond,
    skillCatalog,
    eventDelayMs,
    failWith,
  });
  const events: AssistantEvent[] = [];
  const client = createAssistantClient<Metadata>({
    surface: "docs",
    fetch: server.fetch,
    onEvent: (event) => events.push(event),
  });
  return {
    assistant: createAssistant<Metadata>({ client, ...options }),
    server,
    events,
  };
}
