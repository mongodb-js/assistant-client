import type {
  FileCitationAnnotation,
  OutputTextAnnotation,
} from "./streamEvents.js";

export const VERIFIED_ANSWER_FILENAME = "verified_answer";
const PROMOTION_URI_PROTOCOL = "promotion:";
const PROMOTION_TEXT_PARAM = "text=";
const PROMOTION_TOPIC_PARAM = "topic=";
const PROMOTION_URL_PARAM = "url=";
export const AGENT_SKILLS_URL_PREFIX =
  "https://github.com/mongodb/agent-skills/";

/** Proposed: server-suggested follow-up prompt. */
const SUGGESTED_PROMPT_FILENAME = "suggested_prompt";

interface ReferenceAnnotation {
  kind: "reference";
  url: string;
  title: string;
}

interface SkillAnnotation {
  kind: "skill";
  name: string;
  url: string;
}

interface VerifiedAnswerAnnotation {
  kind: "verified_answer";
  id: string;
  updatedAt?: Date;
}

export interface PromotionAnnotation {
  kind: "promotion";
  type: string;
  title: string;
  text: string;
  url: string;
  topic?: string;
}

interface SuggestedPromptAnnotation {
  kind: "suggested_prompt";
  text: string;
  index: number;
}

interface UnknownAnnotation {
  kind: "unknown";
  annotation: OutputTextAnnotation;
}

export type AssistantAnnotation =
  | ReferenceAnnotation
  | SkillAnnotation
  | VerifiedAnswerAnnotation
  | PromotionAnnotation
  | SuggestedPromptAnnotation
  | UnknownAnnotation;

function isFileCitation(
  annotation: OutputTextAnnotation
): annotation is FileCitationAnnotation {
  return (
    annotation.type === "file_citation" &&
    typeof annotation.file_id === "string" &&
    typeof annotation.filename === "string"
  );
}

/**
  The server builds the query with encodeURI, which leaves `&`, `+`, and `#`
  in values unescaped. It writes `title`, `text`, an optional `topic`, then
  `url`, so each value runs up to the next of those params.
  TODO(EAI-2692): Parse with URLSearchParams once the server encodes each value.
 */
function splitPromotionQuery(query: string) {
  const params = `&${query}`;
  const urlStart = params.indexOf(`&${PROMOTION_URL_PARAM}`);
  if (urlStart === -1) return undefined;
  const textStart = params.indexOf(`&${PROMOTION_TEXT_PARAM}`);
  const topicStart = params.lastIndexOf(`&${PROMOTION_TOPIC_PARAM}`, urlStart);
  const hasText = textStart !== -1 && textStart < urlStart;
  const hasTopic = topicStart !== -1 && topicStart > textStart;
  const readValue = (start: number, param: string, end: number) =>
    decodeURIComponent(params.slice(start + 1 + param.length, end));
  return {
    text: hasText
      ? readValue(
          textStart,
          PROMOTION_TEXT_PARAM,
          hasTopic ? topicStart : urlStart
        )
      : undefined,
    topic: hasTopic
      ? readValue(topicStart, PROMOTION_TOPIC_PARAM, urlStart)
      : undefined,
    url: readValue(urlStart, PROMOTION_URL_PARAM, params.length),
  };
}

function parsePromotion(
  annotation: FileCitationAnnotation
): PromotionAnnotation | undefined {
  try {
    const { filename } = annotation;
    const uri = new URL(filename);
    const queryStart = filename.indexOf("?");
    if (uri.protocol !== PROMOTION_URI_PROTOCOL || queryStart === -1) {
      return undefined;
    }
    // Read the raw query so a literal `#` stays part of the URL.
    const query = splitPromotionQuery(filename.slice(queryStart + 1));
    if (!query?.url) return undefined;
    // encodeURI doesn't escape `&` in `title`; file_id holds the exact title.
    return {
      kind: "promotion",
      type: uri.hostname,
      title: annotation.file_id,
      text: query.text ?? "",
      url: query.url,
      topic: query.topic,
    };
  } catch {
    return undefined;
  }
}

/**
  Classifies the annotation encodings the Assistant server uses on top of
  the OpenAI `url_citation` and `file_citation` types.
 */
export function classifyAnnotation(
  annotation: OutputTextAnnotation
): AssistantAnnotation {
  if (
    annotation.type === "url_citation" &&
    typeof annotation.url === "string"
  ) {
    return {
      kind: "reference",
      url: annotation.url,
      title:
        typeof annotation.title === "string"
          ? annotation.title
          : annotation.url,
    };
  }
  if (!isFileCitation(annotation)) {
    return { kind: "unknown", annotation };
  }
  const { file_id, filename, index = 0 } = annotation;
  if (filename === VERIFIED_ANSWER_FILENAME) {
    return {
      kind: "verified_answer",
      id: file_id,
      updatedAt: index > 0 ? new Date(index) : undefined,
    };
  }
  if (filename === SUGGESTED_PROMPT_FILENAME) {
    return { kind: "suggested_prompt", text: file_id, index };
  }
  if (filename.startsWith(AGENT_SKILLS_URL_PREFIX)) {
    return { kind: "skill", name: file_id, url: filename };
  }
  return parsePromotion(annotation) ?? { kind: "unknown", annotation };
}

/**
  Builds a promotion annotation. Each query parameter is encoded on its
  own, so promotion URLs that carry their own query strings survive.
  Proposed for the server; only the SDK's fake server uses it today.
 */
export function makePromotionAnnotation({
  promotion,
  index,
}: {
  promotion: Omit<PromotionAnnotation, "kind">;
  index: number;
}): FileCitationAnnotation {
  const query = Object.entries({
    title: promotion.title,
    text: promotion.text,
    ...(promotion.topic ? { topic: promotion.topic } : {}),
    url: promotion.url,
  })
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return {
    type: "file_citation",
    file_id: promotion.title,
    filename: `${PROMOTION_URI_PROTOCOL}//${promotion.type}?${query}`,
    index,
  };
}

/**
  Builds the proposed follow-up prompt annotation. The server doesn't send
  follow-ups yet; only the SDK's fake server uses it today.
 */
export function makeSuggestedPromptAnnotation({
  text,
  index,
}: {
  text: string;
  index: number;
}): FileCitationAnnotation {
  return {
    type: "file_citation",
    file_id: text,
    filename: SUGGESTED_PROMPT_FILENAME,
    index,
  };
}
