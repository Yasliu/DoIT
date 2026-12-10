export type DueBucket = "overdue" | "today" | "upcoming" | "later" | "none";

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const WEEKDAY_ALIASES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

/** Formats a local Date as YYYY-MM-DD. */
export function toLocalDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Parses a strict YYYY-MM-DD date string to local noon, returning null on invalid calendar dates. */
export function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

/** Local YYYY-MM-DD `offsetDays` from `now`. */
export function offsetDateKey(offsetDays: number, now: Date = new Date()): string {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  base.setDate(base.getDate() + offsetDays);
  return toLocalDateKey(base);
}

/** Replaces inline code spans so due-date parsing ignores code examples cleanly. */
function maskInlineCode(text: string): string {
  return text.replace(/`[^`]+`/g, (match) => " ".repeat(match.length));
}

export const DUE_TOKEN_FIRST_RE = /(^|[\s(])@(20\d{2}-\d{2}-\d{2})(?=$|[\s)]|[.,;:!?](?=$|\s))/;
export const DUE_TOKEN_RE = /(^|[\s(])@(20\d{2}-\d{2}-\d{2})(?=$|[\s)]|[.,;:!?](?=$|\s))/g;

/** Extracts the first valid inline @YYYY-MM-DD due date from a task line. */
export function extractTaskDueDate(text: string): string | null {
  if (!text) return null;
  const masked = maskInlineCode(text);
  DUE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DUE_TOKEN_RE.exec(masked)) !== null) {
    const key = match[2];
    if (parseDateKey(key)) return key;
  }
  return null;
}

/** The earliest due date on a note's open tasks, or null when none of them has one. */
export function nextOpenDueDate(content: readonly { text: string; is_todo: boolean; completed: boolean }[]): string | null {
  let next: string | null = null;
  for (const item of content) {
    if (!item.is_todo || item.completed) continue;
    const due = extractTaskDueDate(item.text);
    // Date keys sort as text.
    if (due && (next === null || due < next)) next = due;
  }
  return next;
}

/** Removes any valid inline @YYYY-MM-DD due-date tokens outside inline code. */
export function stripTaskDueDate(text: string): string {
  if (!text) return "";
  const codeSpans: string[] = [];
  const withPlaceholders = text.replace(/`[^`]+`/g, (m) => {
    codeSpans.push(m);
    return `\u0000CODE_${codeSpans.length - 1}\u0000`;
  });
  const stripped = withPlaceholders
    .replace(DUE_TOKEN_RE, (full, prefix: string, dateKey: string) =>
      parseDateKey(dateKey) ? prefix : full,
    )
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\(\s*\)/g, "")
    .trim();
  return stripped.replace(/\u0000CODE_(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] ?? "");
}

/** Replaces or clears the inline @YYYY-MM-DD due date on a task line. */
export function setTaskDueDate(text: string, dueDate: string | null): string {
  const clean = stripTaskDueDate(text);
  if (!dueDate) return clean;
  if (!parseDateKey(dueDate)) return clean;
  return clean ? `${clean} @${dueDate}` : `@${dueDate}`;
}

/** Resolves @today, @tomorrow, @mon..@sun, or @next-week into YYYY-MM-DD (without the leading @). */
export function resolveNaturalDateToken(token: string, now: Date = new Date()): string | null {
  const normalized = token.trim().replace(/^@/, "").toLowerCase();
  if (!normalized) return null;
  if (normalized === "today" || normalized === "tod") return offsetDateKey(0, now);
  if (normalized === "tomorrow" || normalized === "tmrw") {
    return offsetDateKey(1, now);
  }
  if (normalized === "next-week" || normalized === "nextweek") {
    const curDay = now.getDay();
    const daysToNextMonday = (8 - curDay) % 7 || 7;
    return offsetDateKey(daysToNextMonday, now);
  }
  if (normalized in WEEKDAY_ALIASES) {
    const target = WEEKDAY_ALIASES[normalized];
    let diff = (target - now.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    return offsetDateKey(diff, now);
  }
  if (parseDateKey(normalized)) return normalized;
  return null;
}

const NATURAL_TOKEN_RE = /(^|[\s(])@([a-zA-Z][a-zA-Z-]{1,15})(?=$|[\s)]|[.,;:!?](?=$|\s))/g;
export const NATURAL_DUE_WORD_WITH_DELIM_RE =
  /(^|[\s(])@(today|tod|tomorrow|tmrw|next-week|nextweek|sun|sunday|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)(\s)/i;

/** Expands @today/@tomorrow/@fri/@next-week tokens outside inline code spans into @YYYY-MM-DD. */
export function expandNaturalDueDatesInText(text: string, now: Date = new Date()): string {
  if (!text) return text;
  const codeSpans: string[] = [];
  const withPlaceholders = text.replace(/`[^`]+`/g, (m) => {
    codeSpans.push(m);
    return `\u0000CODE_${codeSpans.length - 1}\u0000`;
  });
  const expanded = withPlaceholders.replace(
    NATURAL_TOKEN_RE,
    (full, prefix: string, word: string) => {
      const resolved = resolveNaturalDateToken(word, now);
      return resolved ? `${prefix}@${resolved}` : full;
    },
  );
  return expanded.replace(/\u0000CODE_(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] ?? "");
}

/** Classifies a YYYY-MM-DD due date relative to `now`. */
export function classifyDueDate(dueDate: string | null, now: Date = new Date()): DueBucket {
  if (!dueDate) return "none";
  const target = parseDateKey(dueDate);
  if (!target) return "none";
  const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  const diffDays = Math.round((target.getTime() - todayNoon.getTime()) / DAY_MS);
  if (diffDays < 0) return "overdue";
  if (diffDays === 0) return "today";
  if (diffDays <= 7) return "upcoming";
  return "later";
}

/** Human-readable due-date badge label ("Yesterday", "Today", "Tomorrow", "Fri, Dec 8", etc.). */
export function formatDueDateLabel(dueDate: string, now: Date = new Date()): string {
  const target = parseDateKey(dueDate);
  if (!target) return dueDate;
  const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  const diffDays = Math.round((target.getTime() - todayNoon.getTime()) / DAY_MS);
  if (diffDays === -1) return "Yesterday";
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  const month = MONTHS[target.getMonth()];
  const day = target.getDate();
  if (diffDays > 1 && diffDays <= 6) {
    return `${WEEKDAYS_SHORT[target.getDay()]}, ${month} ${day}`;
  }
  if (target.getFullYear() === todayNoon.getFullYear()) {
    return `${month} ${day}`;
  }
  return `${month} ${day}, ${target.getFullYear()}`;
}
