# @mongodb-js/assistant-ui

React UI for the MongoDB Assistant, built on Via chat components and
[`@mongodb-js/assistant-sdk`](../assistant-sdk/README.md).

**Full docs:** "Get Started with the Assistant SDK and UI" on the
MongoDB Assistant docs site (internal).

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
modal or fullscreen shell. "Render the Chat UI" on the docs site covers
every prop, including `toolRenderers`, `onNavigate`, and
`confirmClearChat`. `AssistantChat` can't tell when the host shows or
hides it, so the host reports it with `assistant.track()`.

Only `http`, `https`, and relative URLs render as links. `onNavigate`
doesn't gate links, because middle and modified clicks skip it, so
open only `https` URLs and your own routes from it.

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
