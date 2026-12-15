# @mongodb-js/assistant-sdk

Framework-agnostic SDK for the MongoDB Assistant, in two layers:

- `createAssistantClient`: one Responses API request at a time, with
  headers, privacy settings, typed errors, feedback, skills and
  telemetry.
- `createAssistant`: a conversation, with history, context, tools, MCP
  servers, approvals and telemetry for whole turns.
  [`@mongodb-js/assistant-ui`](../assistant-ui/README.md)
  renders it.

```ts
import {
  createAssistant,
  createAssistantClient,
  createNavigationTool,
  type AssistantTool,
} from "@mongodb-js/assistant-sdk";

const getSelectionTool: AssistantTool = {
  name: "get_selection",
  description: "Returns the text the user selected.",
  inputSchema: { type: "object", properties: {} },
  strict: false,
  execute: async () => ({ text: String(getSelection()) }),
};

const client = createAssistantClient({
  surface: "docs",
  analytics: () => ({ segmentAnonymousId: segment.user().anonymousId() }),
  onEvent: (event) => segment.track(event.name, event),
});

const assistant = createAssistant({
  client,
  privacy: { store: true },
  // Runs before each user turn, so it can read the page's current state.
  prepareTurn: () => ({
    context: `The user is reading ${location.pathname}.`,
    tools: [
      getSelectionTool,
      createNavigationTool({
        destinations: { billing: "Billing and invoices" },
        resolve: async () => ({
          kind: "link",
          url: "/billing",
          title: "Billing",
        }),
      }),
    ],
  }),
});

assistant.subscribe(() => render(assistant.getSnapshot()));
const outcome = await assistant.sendMessage("Explain the selected code");
```

`sendMessage` and `retry` resolve with how the send ended: `complete`,
`stopped`, `failed` (the error is in the snapshot), `cancelled`
(`prepareTurn` returned false, the confirmation was rejected, or there
was nothing to retry) or
`superseded` (a later send, retry or new conversation replaced it).

Use the client layer alone for single-shot features:

```ts
const { text } = await client.streamResponse({
  model: "mongodb-chat-latest",
  input: "Summarize this error: …",
}).completed;
```

## MCP

`@mongodb-js/assistant-sdk/mcp` adapts a connected
`@modelcontextprotocol/sdk` client:

```ts
import { fromMcpClient } from "@mongodb-js/assistant-sdk/mcp";

const mongodb = fromMcpClient(mcp);

createAssistant({
  client,
  prepareTurn: () => ({
    mcpServers: [{ type: "client", name: "mongodb", connection: mongodb }],
  }),
});
```

MCP tools that may be destructive (no `readOnlyHint`, and
`destructiveHint` not false) need the user's approval before they run.
Add others with `approvals.requireApproval`.

The SDK doesn't answer elicitations, so create the client without that
capability. Without it, the MongoDB MCP server runs the tools it would
confirm without asking, including `aggregate` pipelines with `$out` or
`$merge`, which are annotated read-only. Start the server with
`readOnly`, or require approval for `aggregate`.

Tool names must be unique across tools and MCP servers. MCP tools run
on the client and are sent to the backend as function tools.
`callTool` receives the tool call ID and the message's metadata.

A call may run for `MCP_CALL_TIMEOUT_MS` (five minutes), and a server
that takes over ten seconds to list its tools is left out of that turn.

## Message Metadata

Declare the host's message data once, on the client, and the assistant
takes its type from there:

```ts
const client = createAssistantClient<{ connectionId?: string }>({
  surface: "compass",
  onEvent: (event, { messageMetadata }) =>
    track(event.name, event, messageMetadata?.connectionId),
});
const assistant = createAssistant({
  client,
  prepareTurn: () => ({ metadata: { connectionId: activeConnectionId() } }),
});
```

Each message takes `SendMessageInput.metadata`, or else the metadata
`prepareTurn` returns. Answers inherit it, tools and MCP calls get it as
`messageMetadata`, `onEvent` gets it beside each event, and it is
exported with the conversation but never sent to the backend. A tool
that reads it declares it, as `AssistantTool<Input, Output, Metadata>`;
tools that ignore it fit any assistant.

## Persisting a conversation

`exportState()` returns an opaque, JSON-serializable snapshot. Pass it
back as `initialState` to continue the conversation, in either privacy
mode:

```ts
localStorage.setItem("assistant", JSON.stringify(assistant.exportState()));

const saved = localStorage.getItem("assistant");
const assistant = createAssistant({
  client,
  initialState: saved ? JSON.parse(saved) : undefined,
});
```

`createAssistant` throws when `initialState` is malformed or comes from
a version this SDK does not support, so restore inside a `try`/`catch`
and fall back to a new conversation. An answer that was streaming when
the state was exported is restored as `stopped`, and a turn still in
`prepareTurn` is not captured at all. The snapshot holds the whole
transcript and every message's `metadata`, so store it where that data
is allowed to live.

## Requirements

The SDK uses ES2023 built-ins such as `Array.prototype.findLast`, so it
needs Chrome 97, Firefox 104, Safari 15.4 or Node 18 and later.

## Testing

`@mongodb-js/assistant-sdk/testing` exports `createFakeAssistantServer()`,
a `fetch` that streams scripted responses in the Assistant server's
event order, and `createMockAssistant()`, a real Assistant over it:

```ts
const { assistant, server, events } = createMockAssistant({
  respond: ({ index }) =>
    index === 0
      ? [{ type: "function_call", name: "get_selection", arguments: {} }]
      : [{ type: "text", text: "That code creates an index." }],
  prepareTurn: () => ({ tools: [getSelectionTool] }),
});
```

```sh
npm run build
npm test
```

## Contributing

MongoDB develops this package in an internal repository and publishes it
from [`mongodb-js/assistant-client`](https://github.com/mongodb-js/assistant-client),
a read-only mirror. To report a bug, open an issue there.
