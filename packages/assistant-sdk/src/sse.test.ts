import { describe, expect, it } from "vitest";
import { readServerSentEventData } from "./sse.js";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  });
}

async function collect(chunks: string[]) {
  const data = [];
  for await (const item of readServerSentEventData({
    body: streamOf(chunks),
  })) {
    data.push(item);
  }
  return data;
}

describe("readServerSentEventData", () => {
  it("parses events split across chunks", async () => {
    expect(
      await collect([
        "event: a\nda",
        'ta: {"x":1}\n',
        "\nevent: b\ndata: 2\n\n",
      ])
    ).toEqual(['{"x":1}', "2"]);
  });

  it("handles CRLF split between chunks", async () => {
    expect(await collect(["data: 1\r", "\n\r\ndata: 2\r\n\r\n"])).toEqual([
      "1",
      "2",
    ]);
  });

  it("joins multi-line data and skips comments", async () => {
    expect(await collect([": keep-alive\ndata: a\ndata: b\n\n"])).toEqual([
      "a\nb",
    ]);
  });

  it("flushes a final event without a trailing blank line", async () => {
    expect(await collect(["data: last"])).toEqual(["last"]);
  });

  it("cancels the body when the reader stops early", async () => {
    let isCancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 1\n\ndata: 2\n\n"));
      },
      cancel() {
        isCancelled = true;
      },
    });

    for await (const data of readServerSentEventData({ body })) {
      expect(data).toBe("1");
      break;
    }

    expect(isCancelled).toBe(true);
  });

  it("cancels a pending read on abort", async () => {
    const controller = new AbortController();
    let isCancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        isCancelled = true;
      },
    });
    const data = readServerSentEventData({ body, signal: controller.signal });
    const next = data.next();

    controller.abort();

    await expect(next).resolves.toEqual({ done: true, value: undefined });
    expect(isCancelled).toBe(true);
  });

  it("decodes a character split across chunks", async () => {
    const bytes = new TextEncoder().encode("data: café\n\n");
    const splitAt = bytes.length - 3;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, splitAt));
        controller.enqueue(bytes.slice(splitAt));
        controller.close();
      },
    });
    const data = [];
    for await (const item of readServerSentEventData({ body })) data.push(item);

    expect(data).toEqual(["café"]);
  });
});
