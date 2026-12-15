import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";

declare module "vitest" {
  // Merges into vitest's own Matchers, so the type parameters must match it.
  // eslint-disable-next-line @typescript-eslint/no-empty-interface, @typescript-eslint/no-unused-vars
  interface Matchers<R extends void | Promise<void>, T = unknown>
    extends TestingLibraryMatchers<unknown, R> {}
}
