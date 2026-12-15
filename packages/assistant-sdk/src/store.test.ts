import { describe, expect, it, vi } from "vitest";
import { createStore } from "./store.js";

const nextMicrotask = () =>
  new Promise<void>((resolve) => queueMicrotask(resolve));

describe("createStore", () => {
  it("notifies once per microtask however often it is set", async () => {
    const store = createStore({ initial: 0, onListenerError: vi.fn() });
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(1);
    store.set(2);
    store.set(3);
    await nextMicrotask();

    expect(listener).toHaveBeenCalledOnce();
    expect(store.get()).toBe(3);
  });

  it("keeps notifying when a listener throws", async () => {
    const onListenerError = vi.fn();
    const store = createStore({ initial: 0, onListenerError });
    const error = new Error("Broken listener");
    const listener = vi.fn();
    store.subscribe(() => {
      throw error;
    });
    store.subscribe(listener);

    store.set(1);
    await nextMicrotask();

    expect(listener).toHaveBeenCalledOnce();
    expect(onListenerError).toHaveBeenCalledWith(error);
  });

  it("stops notifying after unsubscribe and dispose", async () => {
    const store = createStore({ initial: 0, onListenerError: vi.fn() });
    const unsubscribed = vi.fn();
    const disposed = vi.fn();
    store.subscribe(unsubscribed)();
    store.subscribe(disposed);

    store.dispose();
    store.set(1);
    await nextMicrotask();

    expect(unsubscribed).not.toHaveBeenCalled();
    expect(disposed).not.toHaveBeenCalled();
  });
});
