# @mongodb-js/assistant-ui

## 0.3.1

### Patch Changes

- dd7a2a4: Support Node 22 and npm 10. `engines` is now `node >=22` and `npm >=10`, so installs with `engine-strict` no longer fail outside Node 24 and npm 11.

## 0.3.0

### Minor Changes

- 0f8d064: Require `@via-ds/components` 0.26. Hosts must upgrade Via to match. Thinking verbs now rotate every 2.5 seconds.
- dc536cb: Show tool call progress with Via's `ToolCall`: a spinner while a call waits for approval or runs, a warning when it fails, and "Ran", "Rejected", or "Cancelled" before the tool name once it settles. A call that needs approval also gets an `ActionCard` asking "Run <name>?" (or "Run <name> on <server>?") with Reject and Run, which goes away once decided. Every call is still an `article` labeled "Tool call: <name>". The approval card inside it is labeled "Approval for <name>". Calls with nothing to show can't be expanded.

### Patch Changes

- 67e9557: `AssistantNavigationCard` no longer shows a link result's `description`. The model's reply already says what the page is for, so the card shows only the link. Choice options still show their `detail`.
- ddb8545: Trim the README and point to the new Assistant SDK and UI docs site. Document each telemetry event and field in JSDoc. No behavior change.
- 00b1cc0: Speed up the Playwright e2e tests on CI. Test-only change with no behavior change.
- 8a81e8a: Stop the conversation-full follow-ups test from timing out on CI. Test-only change with no behavior change.

## 0.2.0

### Minor Changes

- d437cca: Require `@via-ds/components` 0.24 and `@via-ds/icons` 0.3. Hosts must upgrade Via to match. This fixes the `/` skill menu stretching to the full width with long skill descriptions, and aligns "Thought" with the message text.

### Patch Changes

- c5da9dd: Import `expect` from Vitest in the test utilities, so they build without Jest's global types. Test-only change with no behavior change.
- f5a9055: Polish the chat UI to match the design: a centered disclaimer that links to the AI and data usage FAQ, a "Clear chat" trash button and tooltips in the header, an empty state pinned above the composer (centered in fullscreen) with a default description and full-width suggested prompts, a scrollbar at the screen edge in fullscreen, "Thought for Ns" on the thinking block, a smaller "Related resources" label without a count, and a copy button on code blocks. `EmptyState.description` accepts `null` to hide the default description, and a new `confirmClearChat` prop lets the host confirm before Clear chat starts a new conversation. `onNavigate` now also receives the disclaimer link, with the new `"disclaimer"` kind.
- 5c8b556: Time out a pending message confirmation instead of hanging the turn forever. Give the tool-count and input-item limits their own error codes (`tool-limit`, `input-item-limit`) instead of a generic `bad-request`. Report `message_length` on feedback events.
- 656ec59: Ratings now show up on failed or stopped turns, not just completed ones. Tool call cards stay collapsed until you expand them, and long outputs get truncated instead of always rendering in full. Fixes a crash when expanding a card whose request or response serializes to `undefined` (e.g. a symbol or a `toJSON()` returning `undefined`). Feedback errors explain what actually went wrong instead of showing one generic message every time. Also fills in missing test coverage for the feedback comment and label limits.
- ac82b7f: Add tests that raw HTML, broken markup, and unsafe or non-web links in model text render as text. Test-only change with no behavior change.
- 728b4fb: Stop a flaky conversation-full test from timing out on CI. Test-only change with no behavior change.
- 4151704: Move `ERROR_MESSAGES` into its own `errorMessages.ts` module so `AssistantMessageActions` no longer imports from `AssistantMessageView`. No behavior change.
- 90fe6f1: A sent feedback rating now stays highlighted as selected instead of greying out both thumbs, and a thumbs up shows the "Feedback submitted!" confirmation like a thumbs down does.
- 67ff58a: Skill tokens in messages now link to the skill's source when it matches a skill in the assistant's catalog. Tokens with any other URL render as plain text. Clicking one reaches `onNavigate` and is reported like other message links, with the `"markdown"` kind.
- 0a1b2d8: Add 16px of space between the empty state's description and its suggested prompts. In the playground, slow, flaky, and rejected responses are now switches that work with any prompt, and the Atlas sign-in banner is behind a switch and hidden by default.
- 6def950: Add a Mock / Staging toggle to the playground, so it can run against the real deployed Assistant server (`https://knowledge-dev.mongodb.com`) instead of only scripted mock responses. The starting backend can also be set via the `backend` URL query param or the `VITE_PLAYGROUND_BACKEND` env var.
- cd0e91d: Show each skill's description in a tooltip beside the active or hovered row of the `/` skill menu, instead of inline, so the menu stays compact.
- 439233e: Add a Playwright-based streaming benchmark for assistant-ui, run via the `benchmark` and `benchmark:summary` scripts, to track streaming performance regressions.
- bd9528a: Show the thinking indicator, with its rotating verbs, when an answer pauses after its first text, such as while the server searches the docs. `AssistantMessage` has a new `isWritingText` flag that is true while answer text is arriving.
- 6f94a5d: Set the license to `UNLICENSED` and ship a `LICENSE` file with MongoDB's copyright. Point `repository`, `homepage`, and `bugs` at the `mongodb-js/assistant-client` repository that publishes these packages, and send bug reports to its issues.

## 0.1.1

### Patch Changes

- 31d2513: Add `packages/assistant-sdk/CONTRIBUTING.md`, the contributor runbook for local development (playground, fake server, Via stand-ins), tests, the contract-test fixture, Changesets, and the release process. Link to it from both packages' READMEs and from the root `CONTRIBUTING.md`.
- 0b59cdb: Use node@24 and npm@11

## 0.1.0

### Minor Changes

- e11596e: Initial release of the MongoDB Assistant SDK and UI.

### Patch Changes

- 2353f80: Run the assistant-ui Playwright e2e suite on pull requests via the `e2e` job in the `assistant-packages-checks` GitHub Actions workflow, with retries and an HTML report artifact on failure.
