# @mongodb-js/assistant-ui

## 0.1.1

### Patch Changes

- 31d2513: Add `packages/assistant-sdk/CONTRIBUTING.md`, the contributor runbook for local development (playground, fake server, Via stand-ins), tests, the contract-test fixture, Changesets, and the release process. Link to it from both packages' READMEs and from the root `CONTRIBUTING.md`.
- 0b59cdb: Use node@24 and npm@11

## 0.1.0

### Minor Changes

- e11596e: Initial release of the MongoDB Assistant SDK and UI.

### Patch Changes

- 2353f80: Run the assistant-ui Playwright e2e suite on pull requests via the `e2e` job in the `assistant-packages-checks` GitHub Actions workflow, with retries and an HTML report artifact on failure.
