import { z } from "zod";
import { describeZodError } from "./errors.js";
import type { AssistantTool } from "./tools.js";

export const DEFAULT_NAVIGATION_TOOL_NAME = "navigate";
export const DESCRIBE_SCREEN_TOOL_NAME = "describe_screen";

const NAVIGABLE_PROTOCOLS: readonly string[] = ["http:", "https:"];
// Lets relative URLs parse. Only the resolved protocol is read.
const RELATIVE_URL_BASE = "http://relative.invalid";
const UNSAFE_URL_MESSAGE = "Only http and https URLs can be opened.";
const NAVIGATION_TOOL_DESCRIPTION =
  "Points the user to a page. Pick the destination that matches what the user asked for:";
const DESCRIBE_SCREEN_TOOL_DESCRIPTION =
  "Describes what the user currently sees. Use it before answering questions about the current page.";

export interface NavigationOption {
  id: string;
  label: string;
  detail?: string;
  url: string;
}

export type NavigationResult =
  | { kind: "link"; url: string; title: string; description?: string }
  | { kind: "choice"; prompt: string; options: readonly NavigationOption[] }
  | { kind: "error"; reason: string };

function getProtocol(url: string): string | undefined {
  try {
    return new URL(url, RELATIVE_URL_BASE).protocol;
  } catch {
    return undefined;
  }
}

/**
  True for http, https, and relative URLs, the only ones a link may open.
 */
export function isNavigableUrl(url: string): boolean {
  const protocol = getProtocol(url);
  return protocol !== undefined && NAVIGABLE_PROTOCOLS.includes(protocol);
}

const NavigableUrlSchema = z.string().refine(isNavigableUrl, {
  error: ({ input }) => {
    const url = String(input);
    return getProtocol(url) === undefined
      ? `"${url}" is not a valid URL.`
      : UNSAFE_URL_MESSAGE;
  },
});

const NavigationResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("link"),
    url: NavigableUrlSchema,
    title: z.string(),
    description: z.string().optional(),
  }),
  z.object({
    kind: z.literal("choice"),
    prompt: z.string(),
    options: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          detail: z.string().optional(),
          url: NavigableUrlSchema,
        })
      )
      .min(1),
  }),
  z.object({ kind: z.literal("error"), reason: z.string() }),
]);

/**
  Tells a navigation tool's output apart from other tools' output. Unsafe
  URLs never match.
 */
export function isNavigationResult(value: unknown): value is NavigationResult {
  return NavigationResultSchema.safeParse(value).success;
}

function describeDestinations(
  destinations: Readonly<Record<string, string>>
): string {
  return Object.entries(destinations)
    .map(([destination, description]) => `- ${destination}: ${description}`)
    .join("\n");
}

/**
  Lets the model point the user to a page. The model picks a destination
  the host listed; the host's `resolve` returns the link or choices the
  user opens, so the model never supplies a URL.
 */
export function createNavigationTool<Destination extends string>({
  name = DEFAULT_NAVIGATION_TOOL_NAME,
  destinations,
  resolve,
}: {
  name?: string;
  /**
    Destinations the model can pick, with descriptions. Leave out any the
    user can't access.
   */
  destinations: Readonly<Record<Destination, string>>;
  resolve: (destination: Destination) => Promise<NavigationResult>;
}): AssistantTool<{ destination: Destination }, NavigationResult> {
  const destinationNames = Object.keys(destinations);
  if (destinationNames.length === 0) {
    throw new Error("A navigation tool needs at least one destination.");
  }
  const destinationList = destinationNames.join(", ");
  // The model can ignore the schema. Check the type first because
  // `Object.hasOwn` coerces non-string keys.
  const isDestination = (value: unknown): value is Destination =>
    typeof value === "string" && Object.hasOwn(destinations, value);

  return {
    name,
    description: [
      NAVIGATION_TOOL_DESCRIPTION,
      describeDestinations(destinations),
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", enum: destinationNames },
      },
      required: ["destination"],
      additionalProperties: false,
    },
    strict: true,
    async execute({ destination }) {
      if (!isDestination(destination)) {
        const picked = String(destination);
        return {
          kind: "error",
          reason: `Unknown destination "${picked}". Pick one of: ${destinationList}.`,
        };
      }
      // `resolve` is host code, so its result is checked before any URL
      // reaches the UI.
      const result = await resolve(destination);
      const parsed = NavigationResultSchema.safeParse(result);
      if (!parsed.success) throw new Error(describeZodError(parsed.error));
      return result;
    },
  };
}

/** Lets the model read a description of what the user sees. */
export function createDescribeScreenTool({
  describe,
}: {
  describe: () => string | Promise<string>;
}): AssistantTool<Record<string, never>, { description: string }> {
  return {
    name: DESCRIBE_SCREEN_TOOL_NAME,
    description: DESCRIBE_SCREEN_TOOL_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    strict: true,
    execute: async () => ({ description: await describe() }),
  };
}
