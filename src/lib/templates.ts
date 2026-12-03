import type { ContentItem, NoteItem, UserTemplate } from "../api/tauriBridge";
import { toLocalDateKey } from "./taskDates";
import { uid } from "./text";

export interface NoteTemplate {
  id: string;
  name: string;
  description: string;
  content: string;
  builtin: boolean;
}

export const DAILY_SHELF = "Daily";

const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const BUILTIN_TEMPLATES: NoteTemplate[] = [
  {
    id: "blank",
    name: "Blank",
    description: "Empty note ready for writing",
    content: "",
    builtin: true,
  },
  {
    id: "daily-plan",
    name: "Daily Plan",
    description: "Focus priorities, tasks, and notes for today",
    content: [
      "## Top Priorities",
      "- [ ] ",
      "- [ ] ",
      "",
      "## Tasks",
      "- [ ] ",
      "",
      "## Notes",
      "",
    ].join("\n"),
    builtin: true,
  },
  {
    id: "meeting-notes",
    name: "Meeting Notes",
    description: "Agenda, discussion notes, and action items",
    content: [
      "## {{title}} · {{date}}",
      "**Attendees:** ",
      "",
      "## Discussion",
      "- ",
      "",
      "## Action Items",
      "- [ ] ",
      "",
    ].join("\n"),
    builtin: true,
  },
  {
    id: "project-brief",
    name: "Project Brief",
    description: "Goal, milestones, and next steps",
    content: [
      "## Goal",
      "",
      "## Milestones",
      "- [ ] ",
      "- [ ] ",
      "",
      "## Open Questions",
      "- ",
    ].join("\n"),
    builtin: true,
  },
  {
    id: "weekly-review",
    name: "Weekly Review",
    description: "Wins, blockers, and next week focus",
    content: [
      "## Wins this week",
      "- ",
      "",
      "## Blockers & learnings",
      "- ",
      "",
      "## Next week",
      "- [ ] ",
      "",
    ].join("\n"),
    builtin: true,
  },
];

export function mergeTemplates(userTemplates: UserTemplate[]): NoteTemplate[] {
  const custom: NoteTemplate[] = userTemplates.map((t) => ({
    id: t.id,
    name: t.name,
    description: "Custom template",
    content: t.content,
    builtin: false,
  }));
  return [...BUILTIN_TEMPLATES, ...custom];
}

/** Expands {{date}}, {{long_date}}, {{day}}, {{time}}, and {{title}} placeholders. */
export function expandTemplateVariables(
  raw: string,
  ctx?: { now?: Date; title?: string },
): string {
  const now = ctx?.now ?? new Date();
  const dateKey = toLocalDateKey(now);
  const longDate = `${MONTHS_LONG[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
  const day = WEEKDAYS_LONG[now.getDay()];
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const title = ctx?.title?.trim() || "Untitled";

  return raw
    .replace(/\{\{\s*date\s*\}\}/gi, dateKey)
    .replace(/\{\{\s*long_date\s*\}\}/gi, longDate)
    .replace(/\{\{\s*day\s*\}\}/gi, day)
    .replace(/\{\{\s*time\s*\}\}/gi, time)
    .replace(/\{\{\s*title\s*\}\}/gi, title);
}

/** Converts template markdown text into NoteItem ContentItems, preserving indented tasks. */
export function templateMarkdownToContent(markdown: string): ContentItem[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return [{ id: uid("line"), text: "", is_todo: false, completed: false }];
  }
  const lines = normalized.split("\n");
  const items: ContentItem[] = lines.map((line) => {
    const todoMatch = /^([ \t]*)[-*]\s+\[([ xX])\](?:\s+(.*))?$/.exec(line);
    if (todoMatch) {
      const indent = todoMatch[1] ?? "";
      const completed = todoMatch[2].toLowerCase() === "x";
      const text = todoMatch[3] ?? "";
      return {
        id: uid("line"),
        text,
        is_todo: true,
        completed,
        ...(indent ? { indent } : {}),
      };
    }
    return {
      id: uid("line"),
      text: line,
      is_todo: false,
      completed: false,
    };
  });
  return items.length > 0 ? items : [{ id: uid("line"), text: "", is_todo: false, completed: false }];
}

export function dailyNoteTitle(now: Date = new Date()): string {
  return toLocalDateKey(now);
}

const ISO_TITLE_RE = /^20\d{2}-\d{2}-\d{2}$/;

export function isDailyNote(note: NoteItem): boolean {
  return (
    (note.category || "").trim().toLowerCase() === DAILY_SHELF.toLowerCase() &&
    ISO_TITLE_RE.test((note.title || "").trim())
  );
}

export function findTodayDailyNote(notes: NoteItem[], now: Date = new Date()): NoteItem | null {
  const title = dailyNoteTitle(now);
  return (
    notes.find(
      (n) =>
        !n.is_settled &&
        (n.title || "").trim() === title &&
        (n.category || "").trim().toLowerCase() === DAILY_SHELF.toLowerCase(),
    ) ?? null
  );
}

/** Finds the most recent prior Daily note strictly before `todayTitle` (lexicographically < todayTitle). */
export function findLatestPriorDailyNote(
  notes: NoteItem[],
  todayTitle: string,
): NoteItem | null {
  const candidates = notes
    .filter((n) => isDailyNote(n) && (n.title || "").trim() < todayTitle)
    .sort((a, b) => (b.title || "").trim().localeCompare((a.title || "").trim()));
  return candidates[0] ?? null;
}

function normalizeTaskSignature(text: string): string {
  return text
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Extracts unfinished non-empty tasks from `priorNote` that are not already present in `todayNote`. */
export function extractCarryOverTasks(priorNote: NoteItem, todayNote: NoteItem): ContentItem[] {
  const existing = new Set(
    todayNote.content
      .filter((item) => item.is_todo)
      .map((item) => normalizeTaskSignature(item.text))
      .filter(Boolean),
  );

  const out: ContentItem[] = [];
  for (const item of priorNote.content) {
    if (!item.is_todo || item.completed) continue;
    const sig = normalizeTaskSignature(item.text);
    if (!sig || existing.has(sig)) continue;
    existing.add(sig);
    out.push({ ...item });
  }
  return out;
}
