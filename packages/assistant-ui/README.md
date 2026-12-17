# @mongodb-js/assistant-ui

React UI for the MongoDB Assistant, built on Via chat components and
[`@mongodb-js/assistant-sdk`](../assistant-sdk/README.md).

```tsx
import { AssistantChat, type ToolRenderers } from "@mongodb-js/assistant-ui";

// Defined once, so the messages don't re-render with every host render.
const TOOL_RENDERERS: ToolRenderers = {
  "atlas-connection-error-debugger": AtlasToolCallCard,
};

<Drawer>
  <AssistantChat
    assistant={assistant}
    starterPrompts={[{ id: "index", label: "How do I create an index?" }]}
    expanded={isFullscreen}
    onExpandedChange={setIsFullscreen}
    onNavigate={({ url }) => router.tryNavigate(url)}
    toolRenderers={TOOL_RENDERERS}
  />
</Drawer>;
```

`AssistantChat` fills its container; the host provides the drawer,
modal or fullscreen shell. Its props and `toolRenderers` are the ways
to customize it.

- `toolRenderers` maps a tool name to a component that gets
  `{ toolCall, message, onApprovalDecision }`. To match the built-in
  card that `AssistantChat` shows for tools without a renderer, show
  progress with Via's `ToolCall` and ask for approval with an
  `ActionCard`. Reject with a `reason` to tell the model why, for
  example that Atlas sign-in failed.
- Client tools that return a `NavigationResult`, such as
  `createNavigationTool`, get `AssistantNavigationCard` by default. MCP
  tools never do; map one to it with
  `toolRenderers={{ navigate: AssistantNavigationCard }}`.
- `onNavigate` gets plain clicks on every rendered link with its kind;
  return `true` when the host handled it. Modified and middle clicks,
  such as opening in a new tab, stay with the browser but are still
  reported.
- Links open only http, https and relative URLs. Any other URL, from the
  model, a source, a promotion or a tool, shows as plain text. Markdown
  images show as links, so model text never makes the page load a URL.
- `confirmClearChat` is asked before Clear chat starts a new
  conversation, so the host can show a confirmation dialog. Resolve
  `false` to keep the current chat.
- `banner` shows host content above the conversation, such as an Atlas
  sign-in state or a non-genuine MongoDB warning.
- For state outside the chat, such as a badge on the drawer button,
  use `assistant.getSnapshot()` and `assistant.subscribe()`.
- `AssistantChat` can't tell when the host shows or hides it, so the host
  reports `Assistant Opened` and `Assistant Closed` with
  `assistant.track()`.

Via (`@via-ds/components` and `@via-ds/icons`) is a peer dependency.
Render `AssistantChat` inside the app's `ViaProvider` and load Via's
styles once with `import "@via-ds/components/index.css";`.

## Playground

The playground runs the UI against an in-memory fake server and an
in-page MCP server, in a drawer, a modal, or full screen. "Simulate a
connection error" shows a Compass-style Atlas sign-in card:

```sh
npm run build -- --scope='@mongodb-js/assistant-*'
cd packages/assistant-ui
npm run dev
```

## Browser Tests

`npm run test:e2e` runs the playground in Chromium, Firefox, and WebKit
with Playwright. Build the packages first, as for the playground. Install
the browsers once with `npx playwright install chromium firefox webkit`,
or pick one with `npm run test:e2e -- --project=webkit`. These run on pull
requests via the `e2e-tests` job in the `assistant-packages-checks`
GitHub Actions workflow.

## Contributing

MongoDB develops this package in an internal repository and publishes it
from [`mongodb-js/assistant-client`](https://github.com/mongodb-js/assistant-client),
a read-only mirror. To report a bug, open an issue there.
