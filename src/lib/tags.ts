import type { NoteItem } from "../api/tauriBridge";

export interface WorkspaceTagSummary {
  tag: string;
  count: number;
  openTasks: number;
}

const FENCE_RE = /^\s*(```|~~~)/;

export const TAG_TOKEN_RE = /(^|[\s(])#([a-zA-Z][a-zA-Z0-9_-]{0,31})(?=$|[\s)]|[.,;:!?](?=$|\s))/g;

/** Rejects CSS hex colors containing digits (e.g. #1b4ed8, #f0f) and uniform repeats (#fff, #aaa),
 *  while keeping real words like #bed, #dad, #cafe, #ace. */
export function isLikelyHexColor(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(lower)) return false;
  if (/\d/.test(lower)) return true;
  return /^([a-f])\1{2,}$/.test(lower);
}

/** Strips inline code, markdown links, and raw URLs so anchors/code are never treated as tags or marks. */
export function stripIgnoredTagContexts(text: string): string {
  return text
    .replace(/`[^`]+`/g, (m) => " ".repeat(m.length))
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, (m) => " ".repeat(m.length))
    .replace(/https?:\/\/\S+/gi, (m) => " ".repeat(m.length));
}

/** Extracts lowercase unique #tags from a single line of text. */
export function extractTagsFromText(text: string): string[] {
  if (!text) return [];
  const cleaned = stripIgnoredTagContexts(text);
  const seen = new Set<string>();
  const out: string[] = [];
  TAG_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_TOKEN_RE.exec(cleaned)) !== null) {
    const raw = match[2];
    if (isLikelyHexColor(raw)) continue;
    const tag = raw.toLowerCase();
    if (!seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

/** Extracts unique lowercase #tags from a note, skipping fenced code blocks and URL fragments. */
export function extractNoteTags(note: NoteItem): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushAll = (tags: string[]) => {
    for (const tag of tags) {
      if (!seen.has(tag)) {
        seen.add(tag);
        out.push(tag);
      }
    }
  };

  pushAll(extractTagsFromText(note.title || ""));

  let inFence = false;
  for (const item of note.content || []) {
    const raw = item.text || "";
    if (!item.is_todo && FENCE_RE.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    pushAll(extractTagsFromText(raw));
  }

  return out;
}

export function noteHasTag(note: NoteItem, tag: string): boolean {
  const needle = tag.trim().replace(/^#/, "").toLowerCase();
  if (!needle) return false;
  return extractNoteTags(note).includes(needle);
}

/** Computes workspace-wide tag counts and open task counts, sorted by frequency then name. */
export function computeWorkspaceTags(
  notes: NoteItem[],
  includeSettled = false,
): WorkspaceTagSummary[] {
  const map = new Map<string, { count: number; openTasks: number }>();

  for (const note of notes) {
    if (!includeSettled && note.is_settled) continue;
    const noteTags = extractNoteTags(note);
    for (const tag of noteTags) {
      const entry = map.get(tag) ?? { count: 0, openTasks: 0 };
      entry.count += 1;
      map.set(tag, entry);
    }

    let inFence = false;
    for (const item of note.content || []) {
      const raw = item.text || "";
      if (!item.is_todo && FENCE_RE.test(raw)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (item.is_todo && !item.completed) {
        const lineTags = extractTagsFromText(raw);
        for (const tag of lineTags) {
          const entry = map.get(tag) ?? { count: 0, openTasks: 0 };
          entry.openTasks += 1;
          map.set(tag, entry);
        }
      }
    }
  }

  return [...map.entries()]
    .map(([tag, stats]) => ({ tag, count: stats.count, openTasks: stats.openTasks }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
