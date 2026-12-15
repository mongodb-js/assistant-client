import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { ASSISTANT_NAME } from "../src/constants.js";
import {
  BENCHMARK_ANSWER,
  BENCHMARK_END_MARKER,
  BENCHMARK_FIRST_TOKEN_MARKER,
  BENCHMARK_REPEAT_COUNT,
} from "../playground/benchmarkAnswer.js";
import {
  FRAME_P95_MS_MAX,
  LONGEST_LONG_TASK_MS_MAX,
  LONG_TASK_TOTAL_MS_MAX,
  TIME_TO_FIRST_TOKEN_MS_MAX,
} from "./thresholds.js";

const INPUT_NAME = "Message MongoDB Assistant";
/** The accessible name AssistantMessageView gives each assistant message (its private `ASSISTANT_MESSAGE_LABEL`). */
const ASSISTANT_MESSAGE_SELECTOR = `[aria-label="${ASSISTANT_NAME} said"]`;
/** Matches `BENCHMARK_RE` in playground/script.ts. */
const BENCHMARK_PROMPT = "Run the streaming benchmark";
/** Appears once per repeat of `BENCHMARK_PARAGRAPH` in playground/script.ts. */
const BENCHMARK_HEADING_RE = /Sharding a collection/g;
/** Via's InputComposer gives the Stop button this aria-label while a turn streams. */
const STOP_BUTTON_SELECTOR = '[aria-label="Stop"]';
const RESULTS_PATH = path.join(process.cwd(), "test-results", "benchmark.json");
/**
  Why measure this at all: the long-task metrics below only count tasks the
  browser formally calls "long", 50ms or more. A 25-40ms frame is already
  worse than the ~16.7ms ideal and would visibly stutter, but it's invisible
  to those metrics, frame interval is what catches that gap.
 */
const FRAME_P95_PERCENTILE = 0.95;
/**
  This only gates whether there's enough data to trust a p95 at all. 
  Every valid frame sample from the whole stream is used in the calculation. 
  Without it, `percentile()` would still run on 1-3 samples and hand back a "p95" 
  that doesn't mean anything. 10 is low enough that a healthy run clears it easily 
  (a normal run captures around 350 frame samples over ~5.2 seconds), but high enough
  to catch something badly broken.
 */
const MIN_FRAME_SAMPLES = 10;
/**
  This checks that the stream actually took its time, the way it's supposed
  to. playground/main.tsx slows down the fake server's chunks with
  `eventDelayMs: 15` (by default it's `0`, and everything arrives at once),
  so our scripted answer streams for around 5 seconds instead of dumping
  instantly. If someone ever removes that setting, the stream would finish
  in a few dozen milliseconds, and every long-task/frame number below would
  be calculated from basically nothing, looking great, but meaning
  nothing. 1 second is a generous line between "streaming normally" and
  "something broke." If the answer finishes almost instantly, waiting
  another second before measuring wouldn't help either, that second would
  just measure an idle screen, not streaming, so the test should fail
  instead of stalling for data it can't get.
 */
const MIN_STREAM_DURATION_MS = 1_000;
const MEDIAN_PERCENTILE = 0.5;
const BENCHMARK_RUN_COUNT = 5;
const PER_RUN_TIMEOUT_BUDGET_MS = 15_000;

interface LongTaskEntry {
  start: number;
  duration: number;
}

interface FrameSample {
  time: number;
  delta: number;
}

interface BenchmarkWindowState {
  longTasks: LongTaskEntry[];
  frames: FrameSample[];
  /** Timestamp of the first animation frame in which the real answer (not the "Thinking…") has rendered text. */
  firstTokenAt?: number;
  /** Timestamp of the first animation frame after the Stop button was seen, then disappeared. */
  completeAt?: number;
}

declare global {
  interface Window {
    __benchmark?: BenchmarkWindowState;
  }
}

interface Metric {
  name: string;
  value: number;
  unit: "ms";
  threshold: number;
  pass: boolean;
  /** The median value from each of the `BENCHMARK_RUN_COUNT` runs. */
  samples: readonly number[];
}

/** What was actually run, so the metrics are legible without reading this file. */
interface RunContext {
  description: string;
  answerLength: number;
  answerRepeatCount: number;
  runCount: number;
  /** Medians across the `runCount` runs. */
  streamDurationMs: number;
  frameSamples: number;
}

/** One run's raw measurements, before they're combined with the other runs into a median. */
interface RunSample {
  firstTokenMs: number;
  longestLongTaskMs: number;
  totalLongTaskMs: number;
  frameP95Ms: number;
  streamDurationMs: number;
  frameSamples: number;
}

function metric(
  name: string,
  samples: readonly number[],
  threshold: number
): Metric {
  const value = percentile(samples, MEDIAN_PERCENTILE);
  return {
    name,
    value,
    unit: "ms",
    threshold,
    pass: value <= threshold,
    samples,
  };
}

/**
  Why round up (`Math.ceil`) to find the percentile's position instead of
  rounding down (`Math.floor`)? Rounding down gives the same answer almost
  all the time, but trips over itself whenever the sample count divides
  evenly into the percentile, e.g. with exactly 20 samples, rounding down
  would accidentally pick the single worst sample instead of the
  95th-percentile one. By design, p95 describes the typical experience: the
  slowest 5% of frames are allowed to be worse than it without moving it.
 */
function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) {
    throw new Error("percentile() needs at least one sample");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil(fraction * sorted.length) - 1;
  return sorted[index];
}

/** How much of a long task actually happened inside our measurement window. */
function overlapWithWindow(
  { start, duration }: LongTaskEntry,
  windowStart: number,
  windowEnd: number
): number {
  const overlapStart = Math.max(start, windowStart);
  const overlapEnd = Math.min(start + duration, windowEnd);
  return Math.max(0, overlapEnd - overlapStart);
}

/**
  Records long tasks, frame-to-frame time, and the first-rendered-token
  timestamp from page load, so observation is already running by the time
  the benchmark prompt is sent.
 */
async function instrumentPage(page: import("@playwright/test").Page) {
  await page.addInitScript(
    ({
      selector,
      marker,
      stopButtonSelector,
    }: {
      selector: string;
      marker: string;
      stopButtonSelector: string;
    }) => {
      const state: BenchmarkWindowState = { longTasks: [], frames: [] };
      window.__benchmark = state;

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({
            start: entry.startTime,
            duration: entry.duration,
          });
        }
      }).observe({ entryTypes: ["longtask"] });

      let last = performance.now();
      let sawStopButton = false;
      function frame(now: number) {
        state.frames.push({ time: now, delta: now - last });
        last = now;
        // Checked once per actual animation frame, so this is the frame the
        // marker first appeared in, not just when the DOM write happened.
        if (state.firstTokenAt === undefined) {
          const message = document.querySelector(selector);
          if (message?.textContent?.includes(marker)) state.firstTokenAt = now;
        }
        // Stamped from inside this same rendering loop, not from a later
        // `page.evaluate()` round trip — that would add IPC/polling latency
        // on top of the real completion time, diluting the frame window
        // with idle time after the turn actually finished.
        if (document.querySelector(stopButtonSelector)) {
          sawStopButton = true;
        } else if (sawStopButton && state.completeAt === undefined) {
          state.completeAt = now;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    },
    {
      selector: ASSISTANT_MESSAGE_SELECTOR,
      marker: BENCHMARK_FIRST_TOKEN_MARKER,
      stopButtonSelector: STOP_BUTTON_SELECTOR,
    }
  );
}

/**
  One streamed answer, start to finish: send it, wait for it to complete,
  confirm the run was actually valid (not cut short, not suspiciously
  fast), and return its raw measurements. Each of `BENCHMARK_RUN_COUNT`
  calls gets a fresh page load.
 */
async function runOnce(
  page: import("@playwright/test").Page
): Promise<RunSample> {
  await page.goto("/");

  const input = page.getByRole("textbox", { name: INPUT_NAME });
  await input.fill(BENCHMARK_PROMPT);
  const sendAt = await page.evaluate(() => performance.now());
  await input.press("Enter");

  const stopButton = page.getByRole("button", { name: "Stop" });
  await expect(stopButton).toBeVisible();
  await expect(stopButton).toHaveCount(0, { timeout: 30_000 });
  // The Stop button can vanish from the DOM a frame before the rAF loop
  // observes it and stamps `completeAt`, so wait for the instrumentation
  // itself rather than racing it right after the DOM assertion above.
  await page.waitForFunction(
    () => window.__benchmark?.completeAt !== undefined
  );

  const state = await page.evaluate(() => window.__benchmark);
  if (!state) throw new Error("Benchmark instrumentation did not run.");
  if (state.firstTokenAt === undefined) {
    throw new Error(
      `The assistant's message never rendered ${BENCHMARK_FIRST_TOKEN_MARKER}.`
    );
  }
  if (state.completeAt === undefined) {
    throw new Error("The Stop button never disappeared.");
  }
  const completeAt = state.completeAt;

  // A stopped or errored stream also makes the Stop button disappear, and a
  // short-circuited stream invalidates every measurement below, so prove
  // the whole answer actually arrived before trusting any of them. Polled
  // (not a single snapshot) in case the final heading commits a tick after
  // the Stop button's own state update.
  const message = page.locator(ASSISTANT_MESSAGE_SELECTOR);
  await expect
    .poll(
      async () =>
        (await message.textContent())?.match(BENCHMARK_HEADING_RE)?.length ?? 0,
      {
        message:
          "assistant message repeat count, did the full answer stream, with no error/stop?",
      }
    )
    .toBe(BENCHMARK_REPEAT_COUNT);
  // The heading count alone can't tell a full answer from one truncated
  // right after its last heading, so also require the real last
  // paragraph's exact closing text.
  await expect
    .poll(
      async () =>
        (await message.textContent())?.trim().endsWith(BENCHMARK_END_MARKER) ??
        false,
      {
        message: "assistant message didn't end with the expected answer text",
      }
    )
    .toBe(true);
  expect(
    completeAt - sendAt,
    "stream duration (ms) — see MIN_STREAM_DURATION_MS"
  ).toBeGreaterThan(MIN_STREAM_DURATION_MS);

  // Clipped to the window: a long task can start inside it but run past
  // `completeAt`, or start just before `sendAt` and bleed into it.
  const longTaskOverlaps = state.longTasks
    .map((task) => overlapWithWindow(task, sendAt, completeAt))
    .filter((duration) => duration > 0);
  // A frame whose own interval [time - delta, time] isn't fully inside the
  // window isn't a meaningful "frame during the stream" sample, so it's
  // excluded rather than partially counted.
  const frameDeltas = state.frames
    .filter(({ time, delta }) => time - delta >= sendAt && time <= completeAt)
    .map(({ delta }) => delta);
  expect(
    frameDeltas.length,
    "frame samples captured during the stream"
  ).toBeGreaterThanOrEqual(MIN_FRAME_SAMPLES);

  return {
    firstTokenMs: state.firstTokenAt - sendAt,
    longestLongTaskMs: Math.max(0, ...longTaskOverlaps),
    totalLongTaskMs: longTaskOverlaps.reduce((sum, d) => sum + d, 0),
    frameP95Ms: percentile(frameDeltas, FRAME_P95_PERCENTILE),
    streamDurationMs: completeAt - sendAt,
    frameSamples: frameDeltas.length,
  };
}

/**
  This streams a long answer through AssistantChat and checks the UI didn't
  choke on it, `BENCHMARK_RUN_COUNT` times, grading the median of each
  metric, so one noisy run can't fail the build on its own.

  - It uses a fake server, so every run gets the same answer. It's testing
    the chat's rendering, not the model's answer quality or real network
    speed.
  - It starts timing right before sending. The browser records when the
    real answer's first token appears in an animation frame — not when the
    message bubble mounts, which happens earlier with just a "Thinking…"
    indicator in it.
  - Each run checks it wasn't bogus: the Stop button must appear and then
    disappear, the expected heading must repeat the full number of times,
    the stream must last over a second, and there must be enough frame
    samples to compute a meaningful p95.
  - Writes summary metrics to `test-results/benchmark.json`.
 */
test("streams a long answer within frame-cost and first-token budgets", async ({
  page,
}) => {
  test.setTimeout(BENCHMARK_RUN_COUNT * PER_RUN_TIMEOUT_BUDGET_MS);
  await instrumentPage(page);

  const samples: RunSample[] = [];
  for (let i = 0; i < BENCHMARK_RUN_COUNT; i++) {
    samples.push(await runOnce(page));
  }

  const of = (pick: (sample: RunSample) => number) => samples.map(pick);

  const metrics: Metric[] = [
    metric(
      "Time to first rendered token",
      of((s) => s.firstTokenMs),
      TIME_TO_FIRST_TOKEN_MS_MAX
    ),
    metric(
      "Longest long task while streaming",
      of((s) => s.longestLongTaskMs),
      LONGEST_LONG_TASK_MS_MAX
    ),
    metric(
      "Total long task time while streaming",
      of((s) => s.totalLongTaskMs),
      LONG_TASK_TOTAL_MS_MAX
    ),
    metric(
      "p95 frame interval while streaming",
      of((s) => s.frameP95Ms),
      FRAME_P95_MS_MAX
    ),
  ];

  const context: RunContext = {
    description:
      "Streams a long, markdown-heavy scripted answer through AssistantChat against the in-memory fake server.",
    answerLength: BENCHMARK_ANSWER.length,
    answerRepeatCount: BENCHMARK_REPEAT_COUNT,
    runCount: BENCHMARK_RUN_COUNT,
    streamDurationMs: percentile(
      of((s) => s.streamDurationMs),
      MEDIAN_PERCENTILE
    ),
    frameSamples: percentile(
      of((s) => s.frameSamples),
      MEDIAN_PERCENTILE
    ),
  };

  mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
  writeFileSync(RESULTS_PATH, JSON.stringify({ context, metrics }, null, 2));

  for (const result of metrics) {
    expect(result.value, `${result.name} (ms)`).toBeLessThanOrEqual(
      result.threshold
    );
  }
});
