export interface BackendOption {
  id: "mock" | "staging";
  label: string;
  /** Unset means the mock backend: use the in-memory fake server instead. */
  baseUrl?: string;
}

export const BACKEND_OPTIONS: readonly BackendOption[] = [
  { id: "mock", label: "Mock" },
  {
    id: "staging",
    label: "Staging",
    baseUrl: "https://knowledge-dev.mongodb.com/api/v1",
  },
];

export type BackendChoice = BackendOption["id"];

const BACKEND_QUERY_PARAM = "backend";

function findOption(id: string | null | undefined): BackendOption | undefined {
  return BACKEND_OPTIONS.find((option) => option.id === id);
}

export function resolveInitialBackend(): BackendChoice {
  const fromQuery = findOption(
    new URLSearchParams(window.location.search).get(BACKEND_QUERY_PARAM)
  );
  if (fromQuery) return fromQuery.id;
  const fromEnv = findOption(import.meta.env.VITE_PLAYGROUND_BACKEND);
  if (fromEnv) return fromEnv.id;
  return "mock";
}

export function baseUrlFor(choice: BackendChoice): string | undefined {
  return findOption(choice)?.baseUrl;
}
