const SKILL_TAG = "skill";
const INVOCATION_SEPARATOR = " ";

/**
  Builds a user message that forces skills. The server runs each skill
  named in a `<skill>name</skill>` tag of the latest user message.
 */
export function formatUserMessageContent({
  text,
  skills = [],
}: {
  text: string;
  skills?: readonly string[];
}): string {
  return [
    ...skills.map((skill) => `<${SKILL_TAG}>${skill}</${SKILL_TAG}>`),
    text,
  ]
    .filter(Boolean)
    .join(INVOCATION_SEPARATOR);
}
