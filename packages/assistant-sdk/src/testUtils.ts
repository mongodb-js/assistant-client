import {
  createAssistant,
  type Assistant,
  type AssistantOptions,
} from "./assistant.js";
import {
  createAssistantClient,
  type AssistantClientOptions,
} from "./client.js";
import type { AssistantSnapshot } from "./conversationState.js";
import type { AssistantEvent } from "./events.js";
import {
  createFakeAssistantServer,
  type FakeAssistantServerOptions,
} from "./testing/index.js";

export function makeTestClient({
  server: serverOptions,
  ...options
}: Partial<AssistantClientOptions> & { server: FakeAssistantServerOptions }) {
  const server = createFakeAssistantServer(serverOptions);
  const events: AssistantEvent[] = [];
  const client = createAssistantClient({
    surface: "docs",
    fetch: server.fetch,
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { client, server, events };
}

export function makeTestAssistant({
  server,
  clientOptions,
  ...options
}: Omit<AssistantOptions, "client"> & {
  server: FakeAssistantServerOptions;
  clientOptions?: Partial<AssistantClientOptions>;
}) {
  const { client, ...rest } = makeTestClient({ server, ...clientOptions });
  return {
    assistant: createAssistant({ client, ...options }),
    client,
    ...rest,
  };
}

export function waitForSnapshot({
  assistant,
  predicate,
}: {
  assistant: Assistant;
  predicate: (snapshot: AssistantSnapshot) => boolean;
}): Promise<AssistantSnapshot> {
  return new Promise((resolve) => {
    const check = () => {
      const snapshot = assistant.getSnapshot();
      if (!predicate(snapshot)) return false;
      unsubscribe();
      resolve(snapshot);
      return true;
    };
    const unsubscribe = assistant.subscribe(check);
    check();
  });
}

export function eventNames(events: readonly AssistantEvent[]): string[] {
  return events.map(({ name }) => name);
}
