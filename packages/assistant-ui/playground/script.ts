import {
  DEFAULT_NAVIGATION_TOOL_NAME,
  type InputItem,
} from "@mongodb-js/assistant-sdk";
import type {
  FakeHttpError,
  FakeStep,
} from "@mongodb-js/assistant-sdk/testing";
import { CONNECTION_DEBUGGER_TOOL_NAME } from "./atlasSignIn.js";
import { BENCHMARK_ANSWER } from "./benchmarkAnswer.js";
import { DROP_COLLECTION_TOOL_NAME } from "./mcpServer.js";

export const LIST_CLUSTERS_TOOL_NAME = "list_clusters";
export const SCHEMA_DESIGN_SKILL = "mongodb-schema-design";
export const SCHEMA_DESIGN_SKILL_URL = `https://github.com/mongodb/agent-skills/blob/main/skills/${SCHEMA_DESIGN_SKILL}/SKILL.md`;

/** Playground switches that change how the mock backend responds. */
export interface ResponseModes {
  slow: boolean;
  search: boolean;
  flaky: boolean;
  reject: boolean;
}

export const RESPONSE_MODE_OPTIONS: readonly {
  id: keyof ResponseModes;
  label: string;
}[] = [
  { id: "slow", label: "Slow responses" },
  { id: "search", label: "Search before answering" },
  { id: "flaky", label: "Flaky responses" },
  { id: "reject", label: "Reject requests" },
];

export const NO_RESPONSE_MODES: ResponseModes = {
  slow: false,
  search: false,
  flaky: false,
  reject: false,
};

const SAMPLE_ANSWER = `An **index** lets MongoDB find documents without scanning the
whole collection. Create one on the fields your queries filter or sort by:

\`\`\`javascript
db.orders.createIndex({ customerId: 1, createdAt: -1 })
\`\`\`

Use \`explain()\` to confirm the query planner picks it. See
[Performance Advisor](https://cloud.mongodb.com/v2#/performance-advisor)
for suggestions.`;

const BENCHMARK_RE = /benchmark/i;
const CONNECTION_ERROR_RE = /connection error/i;
const CLUSTER_RE = /cluster/i;
const DECLINED_RE = /declined|rejected/i;
const DROP_RE = /drop/i;
const BILLING_RE = /billing/i;
/** Pause after each step in slow mode, long enough for a test to stop it. */
const SLOW_STEP_DELAY_MS = 5_000;
const HTTP_SERVICE_UNAVAILABLE = 503;
/** Long enough to see one change of the rotating thinking verb. */
const SEARCH_DELAY_MS = 6_000;
const SEARCH_PREAMBLE: readonly FakeStep[] = [
  { type: "text", text: "Let me search the docs for that." },
  { type: "delay", ms: SEARCH_DELAY_MS },
];
const SKILL_DELAY_MS = 600;
const ANSWER_DELAY_MS = 400;
const ANSWER_CHUNK_SIZE = 4;
const SKILL_TAG = "<skill>";
/** Call ID prefixes, so a tool's output can be matched to the call. */
const CALL_PREFIX = {
  listClusters: "list",
  navigate: "nav",
  debugConnection: "debug",
  dropCollection: "drop",
} as const;

function lastUserText(input: string | readonly InputItem[]): string {
  if (typeof input === "string") return input;
  const user = input.findLast((item) => "role" in item && item.role === "user");
  return user && "content" in user && typeof user.content === "string"
    ? user.content
    : "";
}

type FunctionCallOutput = Extract<InputItem, { type: "function_call_output" }>;

function getOutputText({ output }: FunctionCallOutput): string {
  return typeof output === "string"
    ? output
    : output.map(({ text }) => text).join("");
}

/** Prompts that already failed once in flaky mode, so their retry succeeds. */
const failedPrompts = new Set<string>();

function callId(prefix: string): string {
  return `${prefix}_${Date.now()}`;
}

/** Scripted answers for the playground's fake server. */
export function scriptResponse({
  input,
  modes,
}: {
  input: string | readonly InputItem[];
  modes: ResponseModes;
}): FakeStep[] | FakeHttpError {
  if (modes.reject) {
    return {
      status: HTTP_SERVICE_UNAVAILABLE,
      body: { error: "Service unavailable" },
    };
  }
  const text = lastUserText(input);
  if (modes.flaky && !failedPrompts.has(text)) {
    failedPrompts.add(text);
    return [{ type: "error", code: "server_error", message: "Overloaded" }];
  }
  const steps = modes.search
    ? [...SEARCH_PREAMBLE, ...scriptSteps(input)]
    : scriptSteps(input);
  if (!modes.slow) return steps;
  const lastIndex = steps.length - 1;
  return steps.flatMap((step, index): FakeStep[] =>
    step.type === "delay" || index === lastIndex
      ? [step]
      : [step, { type: "delay", ms: SLOW_STEP_DELAY_MS }]
  );
}

function scriptSteps(input: string | readonly InputItem[]): FakeStep[] {
  // Answer a tool's output only when it comes last. A message sent after an
  // interrupted tool follows that tool's output, and gets its own answer.
  const latest = typeof input === "string" ? undefined : input.at(-1);
  const output = latest?.type === "function_call_output" ? latest : undefined;
  if (output) {
    const declined = DECLINED_RE.test(getOutputText(output));
    if (output.call_id.startsWith(CALL_PREFIX.listClusters)) {
      return [
        {
          type: "text",
          text: "You have **2 clusters**: `Cluster0` (M10) and `Analytics` (M30).",
        },
      ];
    }
    if (output.call_id.startsWith(CALL_PREFIX.navigate)) {
      return [{ type: "text", text: "Billing is one click away." }];
    }
    if (output.call_id.startsWith(CALL_PREFIX.debugConnection)) {
      return [
        {
          type: "text",
          text: declined
            ? "Okay. Connect to Atlas later if you want me to check the cluster."
            : "Cluster0 is running, but your IP address isn't on its access list. Add it under **Network Access**.",
        },
      ];
    }
    return [
      {
        type: "text",
        text: declined
          ? "Okay, I left it as it is."
          : "Done. Let me know if you need anything else.",
      },
    ];
  }

  const text = lastUserText(input);
  if (CONNECTION_ERROR_RE.test(text)) {
    return [
      { type: "text", text: "Let me check the cluster in Atlas." },
      {
        type: "function_call",
        name: CONNECTION_DEBUGGER_TOOL_NAME,
        arguments: {},
        callId: callId(CALL_PREFIX.debugConnection),
      },
    ];
  }
  if (CLUSTER_RE.test(text)) {
    return [
      {
        type: "function_call",
        name: LIST_CLUSTERS_TOOL_NAME,
        arguments: { projectId: "demo" },
        callId: callId(CALL_PREFIX.listClusters),
      },
    ];
  }
  if (DROP_RE.test(text)) {
    return [
      { type: "text", text: "I can drop that collection." },
      {
        type: "function_call",
        name: DROP_COLLECTION_TOOL_NAME,
        arguments: { namespace: "shop.carts" },
        callId: callId(CALL_PREFIX.dropCollection),
      },
    ];
  }
  if (BILLING_RE.test(text)) {
    return [
      {
        type: "function_call",
        name: DEFAULT_NAVIGATION_TOOL_NAME,
        arguments: { destination: "billing" },
        callId: callId(CALL_PREFIX.navigate),
      },
    ];
  }
  if (BENCHMARK_RE.test(text)) {
    return [{ type: "text", text: BENCHMARK_ANSWER }];
  }
  if (text.includes(SKILL_TAG)) {
    return [
      { type: "skill_call", skillName: SCHEMA_DESIGN_SKILL },
      { type: "delay", ms: SKILL_DELAY_MS },
      {
        type: "text",
        text: "Embed `lineItems` in `orders`: they are read together and bounded in size.",
      },
    ];
  }
  return [
    { type: "delay", ms: ANSWER_DELAY_MS },
    { type: "text", text: SAMPLE_ANSWER, chunkSize: ANSWER_CHUNK_SIZE },
    {
      type: "references",
      references: [
        {
          url: "https://www.mongodb.com/docs/manual/indexes/",
          title: "Indexes",
        },
        {
          url: "https://www.mongodb.com/docs/manual/reference/explain-results/",
          title: "Explain Results",
        },
      ],
    },
    {
      type: "promotion",
      promotion: {
        type: "course",
        title: "MongoDB Indexing course",
        text: "Learn to design indexes in 90 minutes.",
        url: "https://learn.mongodb.com/courses/mongodb-indexing-design",
      },
    },
    {
      type: "suggested_prompts",
      prompts: ["How do compound indexes work?", "Drop the carts collection"],
    },
  ];
}
