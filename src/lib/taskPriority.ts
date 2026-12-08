import { stripIgnoredTagContexts } from "./tags";

export type TaskPriority = "high" | "normal" | "low";

export const PRIORITY_TOKEN_FIRST_RE = /(^|[\s(])!(high|low)(?=$|[\s)]|[.,;:!?](?=$|\s))/i;
export const PRIORITY_TOKEN_RE = /(^|[\s(])!(high|low)(?=$|[\s)]|[.,;:!?](?=$|\s))/gi;
export const PRIORITY_EXACT_RE = /^!(high|low)(.*)$/i;

export interface TaskPriorityMatch {
  priority: Exclude<TaskPriority, "normal">;
  index: number;
  length: number;
}

/** Finds the first valid `!high` or `!low` mark on a task line outside code, links, images, and URLs. */
export function findTaskPriority(text: string): TaskPriorityMatch | null {
  if (!text) return null;
  const masked = stripIgnoredTagContexts(text);
  PRIORITY_TOKEN_RE.lastIndex = 0;
  const m = PRIORITY_TOKEN_RE.exec(masked);
  if (!m) return null;
  return {
    priority: m[2].toLowerCase() as "high" | "low",
    index: m.index + m[1].length,
    length: 1 + m[2].length,
  };
}

/** Extracts the effective priority of a task line (`"high" | "normal" | "low"`). */
export function extractTaskPriority(text: string): TaskPriority {
  return findTaskPriority(text)?.priority ?? "normal";
}

/** Strips only the counting priority mark while keeping surrounding spacing and inline code clean. */
export function stripTaskPriority(text: string): string {
  const found = findTaskPriority(text);
  if (!found) return text;
  return (text.slice(0, found.index) + text.slice(found.index + found.length))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\(\s*\)/g, "")
    .trim();
}

/** Replaces or clears the counting priority mark on a task line. */
export function setTaskPriority(text: string, priority: TaskPriority): string {
  const clean = stripTaskPriority(text);
  if (priority === "normal") return clean;
  return clean ? `${clean} !${priority}` : `!${priority}`;
}
