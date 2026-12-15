import * as matchers from "@testing-library/jest-dom/matchers";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi, type MockInstance } from "vitest";

expect.extend(matchers);

/** jsdom lacks the layout observers Via's scrolling components use. */
class NoopResizeObserver implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
class NoopIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
globalThis.ResizeObserver ??= NoopResizeObserver;
globalThis.IntersectionObserver ??= NoopIntersectionObserver;
Element.prototype.scrollTo ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
Range.prototype.getClientRects ??= () => document.body.getClientRects();

const ACT_WARNING = "not wrapped in act(...)";
let actWarnings: string[] = [];
let consoleErrorSpy: MockInstance<typeof console.error>;

beforeEach(() => {
  actWarnings = [];
  const consoleError = console.error.bind(console);
  consoleErrorSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (message.includes(ACT_WARNING)) actWarnings.push(message);
      consoleError(...args);
    });
});

afterEach(() => {
  cleanup();
  consoleErrorSpy.mockRestore();
  expect(actWarnings, "React state updated outside act").toEqual([]);
});
