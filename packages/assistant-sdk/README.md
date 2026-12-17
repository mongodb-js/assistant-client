# @mongodb-js/assistant-sdk

Framework-agnostic SDK for the MongoDB Assistant, in two layers:

- `createAssistantClient`: one Responses API request at a time, with
  headers, privacy settings, typed errors, feedback, skills and
  telemetry.
- `createAssistant`: a conversation, with history, context, tools, MCP
  servers, approvals and telemetry for whole turns.
  [`@mongodb-js/assistant-ui`](../assistant-ui/README.md)
  renders it.

**Full docs:** "Get Started with the Assistant SDK and UI" on the
MongoDB Assistant docs site (internal).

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
`@modelcontextprotocol/sdk` client into a tool source for
`createAssistant`. MCP tools need the user's approval unless they're
annotated with `readOnlyHint: true` or `destructiveHint: false`.

The SDK doesn't answer elicitations, so create the client without that
capability. Without it, the MongoDB MCP server runs the tools it would
confirm without asking, including `aggregate` pipelines with `$out` or
`$merge`, which are annotated read-only. Start the server with
`readOnly`, or require approval for `aggregate`. See "Tools and MCP" on
the docs site.

## Requirements

The SDK uses ES2023 built-ins such as `Array.prototype.findLast`, so it
needs Chrome 97, Firefox 104, Safari 15.4 or Node 18 and later.

## Testing

`@mongodb-js/assistant-sdk/testing` exports `createFakeAssistantServer()`
and `createMockAssistant()`, a real Assistant over an in-memory fake
server. See "Test Your Integration" on the docs site.

## Contributing

MongoDB develops this package in an internal repository and publishes it
from [`mongodb-js/assistant-client`](https://github.com/mongodb-js/assistant-client),
a read-only mirror. To report a bug, open an issue there.
