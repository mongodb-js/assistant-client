# @mongodb-js/assistant-sdk

## 0.1.4

### Patch Changes

- dd7a2a4: Support Node 22 and npm 10. `engines` is now `node >=22` and `npm >=10`, so installs with `engine-strict` no longer fail outside Node 24 and npm 11.

## 0.1.3

### Patch Changes

- ddb8545: Trim the README and point to the new Assistant SDK and UI docs site. Document each telemetry event and field in JSDoc. No behavior change.
- 92bfda1: Strip trailing slashes from `baseUrl` without a regular expression, so a URL with many slashes can't slow it down. No behavior change.

## 0.1.2

### Patch Changes

- 8f42cfb: Allow `auid` in the Responses API request metadata schema (`@mongodb-js/assistant-protocol`).
- 238ca88: Add the `ask_user` wire types to the protocol: question and answer schemas, the `ask_user` request settings (`option_descriptions`, `something_else`), up to 5 questions per call, and skipped answers (`{ question, skipped: true }`).
- 5c8b556: Time out a pending message confirmation instead of hanging the turn forever. Give the tool-count and input-item limits their own error codes (`tool-limit`, `input-item-limit`) instead of a generic `bad-request`. Report `message_length` on feedback events.
- 656ec59: Ratings now show up on failed or stopped turns, not just completed ones. Tool call cards stay collapsed until you expand them, and long outputs get truncated instead of always rendering in full. Fixes a crash when expanding a card whose request or response serializes to `undefined` (e.g. a symbol or a `toJSON()` returning `undefined`). Feedback errors explain what actually went wrong instead of showing one generic message every time. Also fills in missing test coverage for the feedback comment and label limits.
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

- a4fd575: Pass headers as plain object
