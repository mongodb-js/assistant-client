export type LogFields = Record<string, unknown>;

/** Receives diagnostics with IDs only, never prompt or response text. */
export interface AssistantLogger {
  debug(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

export const CONSOLE_LOGGER: AssistantLogger = {
  debug: () => undefined,
  warn: (message, fields) => console.warn(message, fields ?? ""),
  error: (message, fields) => console.error(message, fields ?? ""),
};
