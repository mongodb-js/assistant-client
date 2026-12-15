import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type {
  Assistant,
  AssistantSnapshot,
  AssistantStatus,
  Skill,
} from "@mongodb-js/assistant-sdk";

/**
  Re-renders only when `select` returns a new value, compared with
  `Object.is`, so it must not build a new object or array on every call.
 */
export function useAssistantSelector<Metadata, T>({
  assistant,
  select,
}: {
  assistant: Assistant<Metadata>;
  select: (snapshot: AssistantSnapshot<Metadata>) => T;
}): T {
  const subscribe = useCallback(
    (listener: () => void) => assistant.subscribe(listener),
    [assistant]
  );
  const read = () => select(assistant.getSnapshot());
  return useSyncExternalStore(subscribe, read, read);
}

/** Shared per assistant, so remounting the composer doesn't refetch. */
const skillRequests = new WeakMap<object, Promise<readonly Skill[]>>();
const NO_SKILLS: readonly Skill[] = [];
const SETTLED_STATUSES: ReadonlySet<AssistantStatus> = new Set([
  "idle",
  "error",
]);

/** Calls `onChange` when a turn ends or a new conversation starts, not on every token. */
function subscribeToConversationChanges<Metadata>({
  assistant,
  onChange,
}: {
  assistant: Assistant<Metadata>;
  onChange: () => void;
}): () => void {
  let { threadId, status } = assistant.getSnapshot();
  return assistant.subscribe(() => {
    const next = assistant.getSnapshot();
    const turnEnded =
      !SETTLED_STATUSES.has(status) && SETTLED_STATUSES.has(next.status);
    const isNewConversation = next.threadId !== threadId;
    ({ threadId, status } = next);
    if (turnEnded || isNewConversation) onChange();
  });
}

/**
  The skills the assistant offers. Loaded once per assistant. A failed
  load, as before sign-in, is tried again once a turn ends or a new
  conversation starts.
 */
export function useAssistantSkills<Metadata>({
  assistant,
}: {
  assistant: Assistant<Metadata>;
}): {
  skills: readonly Skill[];
  isLoading: boolean;
} {
  const [loaded, setLoaded] = useState<{
    assistant: Assistant<Metadata>;
    skills: readonly Skill[];
  }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    let unsubscribe: (() => void) | undefined;
    const request = skillRequests.get(assistant) ?? assistant.listSkills();
    skillRequests.set(assistant, request);
    request
      .then((skills) => {
        if (isCurrent) setLoaded({ assistant, skills });
      })
      .catch(() => {
        skillRequests.delete(assistant);
        if (!isCurrent) return;
        setLoaded({ assistant, skills: [] });
        unsubscribe = subscribeToConversationChanges({
          assistant,
          onChange: () => setAttempt((n) => n + 1),
        });
      });
    return () => {
      isCurrent = false;
      unsubscribe?.();
    };
  }, [assistant, attempt]);

  const skills = loaded?.assistant === assistant ? loaded.skills : undefined;
  return { skills: skills ?? NO_SKILLS, isLoading: skills === undefined };
}
