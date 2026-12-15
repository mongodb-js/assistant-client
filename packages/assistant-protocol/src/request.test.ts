import { describe, expect, it } from "vitest";
import {
  CreateResponseRequestBodySchema,
  MAX_TOOLS_CONTENT_LENGTH,
  RESERVED_TOOL_NAMES,
} from "./request.js";

const BASE_BODY = {
  model: "mongodb-agent-latest",
  stream: true,
  store: true,
  input: "What is MongoDB?",
} as const;

describe("CreateResponseRequestBodySchema", () => {
  it("accepts the ask_user opt-in and its settings, and rejects other options", () => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        internal_tools: { ask_user: {} },
      }).success
    ).toBe(true);
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        internal_tools: {
          ask_user: { option_descriptions: false, something_else: false },
        },
      }).success
    ).toBe(true);
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        internal_tools: { ask_user: { max_questions: 5 } },
      }).success
    ).toBe(false);
  });

  it("accepts a replayed ask_user call with its answers", () => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        store: false,
        input: [
          { role: "user", content: "Help me connect" },
          {
            type: "function_call",
            call_id: "call_ask",
            name: "ask_user",
            arguments: "{}",
          },
          {
            type: "function_call_output",
            call_id: "call_ask",
            output: '{"dismissed":true}',
          },
        ],
      }).success
    ).toBe(true);
  });

  it("accepts a minimal request", () => {
    expect(CreateResponseRequestBodySchema.safeParse(BASE_BODY).success).toBe(
      true
    );
  });

  it.each([
    { summary: "auto" },
    { summary: null },
    { effort: "low", summary: "detailed" },
  ])("accepts the reasoning options the server accepts: %o", (reasoning) => {
    expect(
      CreateResponseRequestBodySchema.safeParse({ ...BASE_BODY, reasoning })
        .success
    ).toBe(true);
  });

  it("rejects unknown reasoning options", () => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        reasoning: { effort: "low", verbosity: "high" },
      }).success
    ).toBe(false);
  });

  it("requires a function_call_output after each function_call", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      store: false,
      input: [
        { role: "user", content: "Show my clusters" },
        {
          type: "function_call",
          call_id: "call_1",
          name: "list_clusters",
          arguments: "{}",
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a function_call followed by its output", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      store: false,
      input: [
        { role: "user", content: "Show my clusters" },
        {
          type: "function_call",
          call_id: "call_1",
          name: "list_clusters",
          arguments: "{}",
        },
        { type: "function_call_output", call_id: "call_1", output: "[]" },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects conversation with previous_response_id", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      conversation: "c1",
      previous_response_id: "r1",
    });
    expect(result.success).toBe(false);
  });

  it("rejects continuation without storage", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      store: false,
      previous_response_id: "r1",
    });
    expect(result.success).toBe(false);
  });

  it("rejects reserved metadata keys", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      metadata: { conversation_id: "c1" },
    });
    expect(result.success).toBe(false);
  });

  it("accepts the privacy, search, and output controls the SDK sends", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      store: false,
      input: [
        { role: "developer", content: "The user is on /clusters." },
        { role: "user", content: "Show my clusters" },
      ],
      metadata: {
        sensitive_storage: "false",
        trace: "minimal",
        analytics_id: "u1",
        org_id: "o1",
        project_id: "p1",
        surface: "data-explorer",
      },
      internal_tools: {
        search_content: { version: { isCurrent: true }, source_type: ["docs"] },
      },
      max_output_tokens: 2000,
    });
    expect(result.success).toBe(true);
  });

  it("leaves the output token limit to the server", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      max_output_tokens: 16000,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a search across all versions", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      internal_tools: { search_content: { version: "all" } },
    });
    expect(result.success).toBe(true);
  });

  it("rejects more enabled skills than the server allows", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      skills: {
        clientEnabledSkills: Array.from({ length: 101 }, (_, i) => `s${i}`),
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects tools longer than the server allows", () => {
    const tool = {
      type: "function",
      strict: false,
      name: "lookup",
      description: "x".repeat(MAX_TOOLS_CONTENT_LENGTH),
      parameters: {},
    };

    expect(
      CreateResponseRequestBodySchema.safeParse({ ...BASE_BODY, tools: [tool] })
        .success
    ).toBe(false);
  });

  it("accepts the conversation and tool output shapes the server accepts", () => {
    const result = CreateResponseRequestBodySchema.safeParse({
      ...BASE_BODY,
      conversation: { id: "conv_1" },
      input: [
        {
          type: "function_call_output",
          call_id: "call_1",
          output: [{ type: "output_text", text: "[]" }],
        },
      ],
    });

    expect(result.success).toBe(true);
  });

  it.each(RESERVED_TOOL_NAMES)("rejects tools named %s", (name) => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        tools: [{ type: "function", strict: true, name, parameters: {} }],
      }).success
    ).toBe(false);
  });

  it("rejects item references when store is false", () => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        store: false,
        input: [{ type: "item_reference", id: "msg_1" }],
      }).success
    ).toBe(false);
  });

  it("accepts item references when store is true", () => {
    expect(
      CreateResponseRequestBodySchema.safeParse({
        ...BASE_BODY,
        input: [{ type: "item_reference", id: "msg_1" }],
      }).success
    ).toBe(true);
  });
});
