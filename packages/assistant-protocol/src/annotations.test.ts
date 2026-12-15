import { describe, expect, it } from "vitest";
import {
  classifyAnnotation,
  makePromotionAnnotation,
  makeSuggestedPromptAnnotation,
} from "./annotations.js";

describe("classifyAnnotation", () => {
  it("classifies url citations as references", () => {
    expect(
      classifyAnnotation({
        type: "url_citation",
        url: "https://mongodb.com/docs/atlas",
        title: "Atlas",
        start_index: 0,
        end_index: 0,
      })
    ).toEqual({
      kind: "reference",
      url: "https://mongodb.com/docs/atlas",
      title: "Atlas",
    });
  });

  it("classifies skill citations by their agent-skills URL", () => {
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "mongodb-schema-design",
        filename:
          "https://github.com/mongodb/agent-skills/blob/main/skills/mongodb-schema-design/SKILL.md",
        index: 0,
      })
    ).toMatchObject({ kind: "skill", name: "mongodb-schema-design" });
  });

  it("classifies verified answers and reads the timestamp", () => {
    const updated = Date.UTC(2026, 0, 1);
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "va-1",
        filename: "verified_answer",
        index: updated,
      })
    ).toEqual({
      kind: "verified_answer",
      id: "va-1",
      updatedAt: new Date(updated),
    });
  });

  it("parses promotions encoded as URIs", () => {
    const query = encodeURI(
      "title=Learn Atlas&text=Take the course&topic=atlas&url=https://learn.mongodb.com"
    );
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "Learn Atlas",
        filename: `promotion://course?${query}`,
        index: 0,
      })
    ).toEqual({
      kind: "promotion",
      type: "course",
      title: "Learn Atlas",
      text: "Take the course",
      topic: "atlas",
      url: "https://learn.mongodb.com",
    });
  });

  it("keeps every query parameter of a promotion URL the server encodes", () => {
    const query = encodeURI(
      "title=Learn Atlas&text=Take the course&url=https://learn.mongodb.com/course?a=1&b=2"
    );
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "Learn Atlas",
        filename: `promotion://course?${query}`,
        index: 0,
      })
    ).toMatchObject({
      kind: "promotion",
      text: "Take the course",
      url: "https://learn.mongodb.com/course?a=1&b=2",
    });
  });

  it.each([
    "https://learn.mongodb.com/course#lesson-2",
    "https://learn.mongodb.com/search?q=C++",
  ])("keeps %s as the server encodes it", (url) => {
    const query = encodeURI(`title=Learn&text=Take it&url=${url}`);
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "Learn",
        filename: `promotion://course?${query}`,
        index: 0,
      })
    ).toMatchObject({ kind: "promotion", text: "Take it", url });
  });

  it("keeps promotion titles with reserved characters", () => {
    const query = encodeURI(
      "title=C++ & Rust: Q&A&text=Join us&url=https://learn.mongodb.com"
    );
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "C++ & Rust: Q&A",
        filename: `promotion://event?${query}`,
        index: 0,
      })
    ).toMatchObject({ kind: "promotion", title: "C++ & Rust: Q&A" });
  });

  it.each([
    [
      "title=Learn&text=Patterns & practices&url=https://learn.mongodb.com",
      undefined,
    ],
    [
      "title=Learn&text=Patterns & practices&topic=schema&url=https://learn.mongodb.com",
      "schema",
    ],
  ])("keeps promotion text with reserved characters (%s)", (raw, topic) => {
    expect(
      classifyAnnotation({
        type: "file_citation",
        file_id: "Learn",
        filename: `promotion://course?${encodeURI(raw)}`,
        index: 0,
      })
    ).toMatchObject({ kind: "promotion", text: "Patterns & practices", topic });
  });

  it("round-trips promotions whose URL has its own query string", () => {
    const promotion = {
      type: "skill",
      title: "Schema design",
      text: "Try the skill & more + 100% #1",
      url: "https://learn.mongodb.com/skill?a=1&b=2&q=C++#intro",
    };
    expect(
      classifyAnnotation(makePromotionAnnotation({ promotion, index: 0 }))
    ).toEqual({ kind: "promotion", ...promotion, topic: undefined });
  });

  it("round-trips proposed suggested prompts", () => {
    expect(
      classifyAnnotation(
        makeSuggestedPromptAnnotation({
          text: "How do I add an index?",
          index: 2,
        })
      )
    ).toEqual({
      kind: "suggested_prompt",
      text: "How do I add an index?",
      index: 2,
    });
  });

  it("keeps unrecognized annotations", () => {
    const annotation = { type: "file_citation", file_id: "x", filename: "y" };
    expect(classifyAnnotation(annotation)).toEqual({
      kind: "unknown",
      annotation,
    });
  });
});
