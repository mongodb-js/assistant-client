// No imports: benchmark/streaming.bench.ts imports this directly into a Node
// (not browser) context, so it must stay free of React/via-ds/MCP dependencies.

/**
  One long, markdown-heavy paragraph. Sizing this is deliberate, not incidental: 
  at ~699 characters, repeated `BENCHMARK_REPEAT_COUNT` (6) times.
 */
const BENCHMARK_PARAGRAPH = `## Sharding a collection

Sharding distributes a collection's documents across multiple replica sets so
reads and writes scale horizontally. Pick a **shard key** that spreads writes
evenly and supports your most common queries:

\`\`\`javascript
sh.shardCollection("shop.orders", { customerId: 1, _id: 1 })
\`\`\`

- A key with high cardinality avoids jumbo chunks.
- A monotonically increasing key (like a timestamp) concentrates writes on one shard.
- Querying without the shard key fans out to every shard.

Use \`sh.status()\` to confirm chunks are balanced across shards, and watch the
[Performance Advisor](https://cloud.mongodb.com/v2#/performance-advisor) for
hot shards after a migration.

`;

export const BENCHMARK_REPEAT_COUNT = 6;
/**
  `benchmark/streaming.bench.ts` watches for this substring to detect the
  real answer's first token, instead of just checking for any text at all.
  The assistant message renders a "Thinking…"-style indicator (cycling
  verbs) before any streamed text exists.
 */
export const BENCHMARK_FIRST_TOKEN_MARKER = "Sharding";
/**
  `benchmark/streaming.bench.ts` checks the rendered message ends with this.
  Counting heading repeats alone can't tell a full answer from one truncated
  right after its last heading — this is the real last paragraph's closing
  text, only present once the full answer has streamed in.
 */
export const BENCHMARK_END_MARKER = "hot shards after a migration.";
export const BENCHMARK_ANSWER = BENCHMARK_PARAGRAPH.repeat(
  BENCHMARK_REPEAT_COUNT
);
