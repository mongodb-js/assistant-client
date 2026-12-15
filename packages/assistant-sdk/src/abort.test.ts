import { describe, expect, it, vi } from "vitest";
import { raceAbort } from "./abort.js";

const hanging = (): Promise<never> => new Promise(() => undefined);

describe("raceAbort", () => {
  it("settles like the promise when nothing aborts", async () => {
    const { signal } = new AbortController();

    await expect(
      raceAbort({ promise: Promise.resolve("done"), signal })
    ).resolves.toBe("done");
    await expect(
      raceAbort({ promise: Promise.reject(new Error("Failed")), signal })
    ).rejects.toThrow("Failed");
  });

  it("rejects as aborted as soon as the signal aborts", async () => {
    const controller = new AbortController();
    const raced = raceAbort({ promise: hanging(), signal: controller.signal });

    controller.abort();

    await expect(raced).rejects.toMatchObject({ code: "aborted" });
  });

  it("rejects at once when the signal already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      raceAbort({ promise: Promise.resolve("late"), signal: controller.signal })
    ).rejects.toMatchObject({ code: "aborted" });
  });

  it("handles a rejection from a promise raced after the signal aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const onUnhandled = vi.fn();
    process.on("unhandledRejection", onUnhandled);

    await expect(
      raceAbort({
        promise: Promise.reject(new Error("Host aborted too")),
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ code: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", onUnhandled);

    expect(onUnhandled).not.toHaveBeenCalled();
  });

  it("rejects with the timeout error once the timeout passes", async () => {
    const { signal } = new AbortController();

    await expect(
      raceAbort({
        promise: hanging(),
        signal,
        timeout: { ms: 1, error: () => new Error("Too slow") },
      })
    ).rejects.toThrow("Too slow");
  });
});
