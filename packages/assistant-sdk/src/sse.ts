const LINE_BREAK_RE = /\r\n|\r|\n/;
const FIELD_SEPARATOR = ":";
const DATA_FIELD = "data";

/**
  Yields the `data` of each event in a `text/event-stream` body. An abort
  cancels the body right away, even while a read is pending.
 */
export async function* readServerSentEventData({
  body,
  signal,
}: {
  body: ReadableStream<Uint8Array>;
  signal?: AbortSignal;
}): AsyncGenerator<string> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];
  let isFinished = false;

  const dispatch = (): string | undefined => {
    const data = dataLines.length > 0 ? dataLines.join("\n") : undefined;
    dataLines = [];
    return data;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      // Hold a trailing CR back in case its LF arrives in the next chunk.
      const heldBack = !done && buffer.endsWith("\r") ? "\r" : "";
      const lines = buffer
        .slice(0, buffer.length - heldBack.length)
        .split(LINE_BREAK_RE);
      buffer = done ? "" : (lines.pop() ?? "") + heldBack;
      for (const line of lines) {
        if (line === "") {
          const data = dispatch();
          if (data !== undefined) yield data;
          continue;
        }
        if (line.startsWith(FIELD_SEPARATOR)) continue;
        const separatorIndex = line.indexOf(FIELD_SEPARATOR);
        const field =
          separatorIndex === -1 ? line : line.slice(0, separatorIndex);
        if (field !== DATA_FIELD) continue;
        const value =
          separatorIndex === -1 ? "" : line.slice(separatorIndex + 1);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      if (done) {
        isFinished = true;
        const data = dispatch();
        if (data !== undefined) yield data;
        return;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!isFinished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
