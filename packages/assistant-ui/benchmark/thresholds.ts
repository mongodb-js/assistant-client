/**
  Regression gates for the streaming benchmark (see benchmark/README.md for
  the full measurement methodology).
 */

/** Time from submitting prompt to first token of the real answer appearing in the DOM. */
export const TIME_TO_FIRST_TOKEN_MS_MAX = 1_000;

/**
  Enough margin for CI noise while still catching a single task big enough
  that a user would feel it.
 */
export const LONGEST_LONG_TASK_MS_MAX = 150;

/**
  Local baseline: 0ms. Set well below the ~4-6s the scripted answer takes to
  stream, so this only fires if a meaningful fraction of the stream was
  spent blocking the main thread, not a handful of borderline-long tasks
  that individually still pass LONGEST_LONG_TASK_MS_MAX.
 */
export const LONG_TASK_TOTAL_MS_MAX = 500;

/**
  Local baseline: ~16.7ms (a single frame at 60fps). 50ms is ~3x
  the ideal 16.7ms frame budget: enough margin that normal variance doesn't
  fail the build, but still well short of a stutter a user would notice.
 */
export const FRAME_P95_MS_MAX = 50;
