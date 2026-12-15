# Streaming benchmark

`streaming.bench.ts` drives `AssistantChat` in the playground app against the
in-memory fake server (see `createFakeAssistantServer` in
`@mongodb-js/assistant-sdk/testing`) to measure how the UI handles a long,
streamed response.

## How it works

1. **Load** — the Playwright test opens the playground app, with
   instrumentation (`PerformanceObserver` for long tasks, a
   `requestAnimationFrame` loop) already attached before the page finishes
   loading. Chromium only (`longtask` entries aren't exposed in
   Firefox/WebKit, see `benchmark/playwright.config.ts`), with a single
   worker and no retries, since parallel workers or retries would add noise
   to the timing this exists to measure.
2. **Repeat `BENCHMARK_RUN_COUNT` times** — steps 3-8 below run once per
   repeat, each on a fresh page load (`instrumentPage`'s instrumentation
   only needs to attach once per `Page`; `page.goto` re-triggers it on
   every navigation).
3. **Send** — it types a prompt matching `BENCHMARK_RE` in
   `playground/script.ts` and hits Enter, marking `sendAt`.
4. **Stream** — the fake server streams back a long,
   markdown-heavy scripted answer (`playground/benchmarkAnswer.ts`),
   chunked and paced with `eventDelayMs: 15` in `playground/main.tsx` (the
   SDK's own default is `0`, unpaced) so it arrives the way the real
   server's responses do.
5. **Watch** — while it streams, the frame loop records the first frame the
   real answer's text appears in (not just the "Thinking…" indicator, see
   `BENCHMARK_FIRST_TOKEN_MARKER`), every long task, and every
   frame-to-frame gap.
6. **Wait for done** — it waits for the Stop button to appear, then
   disappear, marking `completeAt`.
7. **Sanity-check before trusting this run** — a stopped or errored stream
   also makes the Stop button disappear, so it polls for the full answer's
   repeated heading (`BENCHMARK_REPEAT_COUNT`) to confirm the stream wasn't
   cut short, and asserts the total duration clears `MIN_STREAM_DURATION_MS`
   to confirm the pacing from step 4 didn't silently break. Both the
   scripted answer's length and that pacing are deliberately sized to clear
   these floors with margin.
8. **Measure** — this run's long tasks and frames are clipped to its own
   `[sendAt, completeAt]` window, then its four raw numbers are computed.
9. **Combine & grade** — each metric's reported value is the *median*
   across all `BENCHMARK_RUN_COUNT` runs, compared against its ceiling in
   `thresholds.ts`; the median, the full per-run range, and context are
   written to `test-results/benchmark.json`; any metric's median over its
   threshold fails the test.
10. **Report** — in CI, a step reads that JSON and posts the numbers to the
    job summary, visible on the PR, whether it passed or failed.

## Metrics

| Metric | What it catches |
| --- | --- |
| Time to first rendered token | Delay before the user sees the real answer after sending a message. Measured as the first animation frame in which a marker unique to the scripted answer appears (`BENCHMARK_FIRST_TOKEN_MARKER`), not just any text, since the message bubble mounts earlier with a "Thinking…" indicator in it. |
| Longest long task while streaming | The single worst main-thread block (tasks over 50ms are a [defined browser concept](https://developer.mozilla.org/en-US/docs/Web/API/Long_Animation_Frame_API)) during the stream, a proxy for "did a render block input/scroll noticeably." Zero long tasks doesn't rule out smaller stalls; that's what the frame-interval metric below is for. |
| Total long task time while streaming | Cumulative main-thread blocking across the whole stream, in case many small tasks add up. |
| p95 frame interval while streaming | How janky the stream felt overall, including jank too small to register as a 50ms+ long task; computed from `requestAnimationFrame` deltas (time *between* frames, not a measured render cost). Uses the nearest-rank formula (`ceil(p × n) − 1`) and fails outright, rather than reporting a misleadingly good `0`, if there are fewer than `MIN_FRAME_SAMPLES` samples. |

## Thresholds

Defined as named constants in `benchmark/thresholds.ts` (full rationale in
the doc comment on each one, this table is the quick-reference version).
The benchmark test fails (non-zero exit, so the `ui-benchmark` CI job goes
red) if any metric's **median across `BENCHMARK_RUN_COUNT` runs** exceeds
its threshold, not any single run, so one noisy run can't fail the build
on its own.

| Constant | Value | Local baseline | Why this number |
| --- | --- | --- | --- |
| `TIME_TO_FIRST_TOKEN_MS_MAX` | 1,000ms | ~85ms | ~12x headroom for CI noise, and roughly Nielsen's "flow of thought stays uninterrupted" ceiling in its own right. |
| `LONGEST_LONG_TASK_MS_MAX` | 150ms | 0ms | 3x the Long Tasks spec's own 50ms minimum; close to RAIL's ~100ms "input delay becomes noticeable" budget. |
| `LONG_TASK_TOTAL_MS_MAX` | 500ms | 0ms | Well below the ~4-6s stream, so it only fires if a meaningful fraction of it was spent blocking the main thread. |
| `FRAME_P95_MS_MAX` | 50ms | ~16.7ms | ~3x the ideal 60fps frame budget, margin for normal variance, short of a stutter a user would notice. |


## Running locally

Results are written to `test-results/benchmark.json` (gitignored) regardless
of pass/fail.

```bash
cd packages/assistant-ui
npm run benchmark
```

## CI

The `ui-benchmark` job in `.github/workflows/assistant-packages-checks.yml`
runs on every PR that touches `packages/assistant-sdk/**` or
`packages/assistant-ui/**`:

1. Runs `npm run benchmark`, which fails the job if any metric regresses
   past its threshold.
2. Writes a markdown table of the results to the job's step summary
   (`$GITHUB_STEP_SUMMARY`), visible on the PR's checks tab, whether the
   benchmark passed or failed.
