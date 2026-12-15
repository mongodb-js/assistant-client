// Reports test-results/benchmark.json: plain text to the console (so it's
// visible directly in the job's raw log, with no download needed) and a
// markdown bullet list appended to $GITHUB_STEP_SUMMARY (visible on the PR).
// Run after `npm run benchmark`, even if it failed.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

interface Metric {
  name: string;
  value: number;
  unit: string;
  threshold: number;
  pass: boolean;
  samples: readonly number[];
}

interface RunContext {
  description: string;
  answerLength: number;
  answerRepeatCount: number;
  runCount: number;
  streamDurationMs: number;
  frameSamples: number;
}

interface Results {
  context: RunContext;
  metrics: readonly Metric[];
}

const RESULTS_PATH = "test-results/benchmark.json";
const NO_RESULTS_MESSAGE =
  "No results to report, the test failed before it could write any " +
  "metrics (see the job logs above for why).";

/** A bullet line, readable both raw (console) and rendered (markdown). `value` is the median of `samples`, shown alongside its range. */
function formatMetricLine({
  name,
  value,
  unit,
  threshold,
  pass,
  samples,
}: Metric): string {
  const icon = pass ? "✅" : "❌";
  const range = `${Math.min(...samples).toFixed(1)}-${Math.max(...samples).toFixed(1)}${unit}`;
  return `- ${icon} ${name}: ${value.toFixed(1)}${unit} median (threshold ${threshold}${unit}, range ${range})`;
}

/** What was actually run, so the metrics below are legible on their own. */
function formatContextLine({
  description,
  answerLength,
  answerRepeatCount,
  runCount,
  streamDurationMs,
  frameSamples,
}: RunContext): string {
  return (
    `${description} Scripted answer: ${answerLength} characters ` +
    `(${answerRepeatCount} repeats). Median of ${runCount} runs: streamed over ` +
    `${streamDurationMs.toFixed(0)}ms, ${frameSamples} frame samples.`
  );
}

const results: Results | undefined = existsSync(RESULTS_PATH)
  ? JSON.parse(readFileSync(RESULTS_PATH, "utf8"))
  : undefined;

console.log(
  results
    ? [
        "Streaming benchmark results:",
        formatContextLine(results.context),
        ...results.metrics.map(formatMetricLine),
      ].join("\n")
    : NO_RESULTS_MESSAGE
);

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  const summary = results
    ? [
        "## Streaming benchmark",
        "",
        formatContextLine(results.context),
        "",
        ...results.metrics.map(formatMetricLine),
        "",
      ].join("\n")
    : `## Streaming benchmark\n\n⚠️ ${NO_RESULTS_MESSAGE}\n`;
  appendFileSync(summaryPath, summary);
}
