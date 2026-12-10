import type { ActivityLog, ContentItem, NoteItem, Shelf, TrashItem } from "../../api/tauriBridge";
import { offsetDateKey, toLocalDateKey } from "../../lib/taskDates";

/** What the preview's backend returns: the same shapes the Rust commands send. */
export interface Dataset {
  notes: NoteItem[];
  shelves: Shelf[];
  trash: TrashItem[];
  activity: ActivityLog;
}

export const DATASETS = ["demo", "worst", "empty", "one", "huge", "priority", "board"] as const;
export type DatasetName = (typeof DATASETS)[number];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let lineSeq = 0;
const line = (text: string, is_todo = false, completed = false): ContentItem => ({
  id: `l${++lineSeq}`,
  text,
  is_todo,
  completed,
});
const task = (text: string, done = false) => line(text, true, done);
const due = (days: number) => `@${offsetDateKey(days)}`;

function note(id: string, title: string, category: string, content: ContentItem[], ageMs: number, extra: Partial<NoteItem> = {}): NoteItem {
  return {
    id,
    title,
    category,
    content,
    last_edited: Date.now() - ageMs,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    font_family: "Instrument Sans",
    media_urls: [],
    ...extra,
  };
}

const shelf = (name: string, icon?: string): Shelf => ({ name, icon: icon ?? null, collapsed: false });

function trashItem(id: string, title: string, category: string, preview: string, deletedAgo: number): TrashItem {
  const deleted_at = Date.now() - deletedAgo;
  return {
    trash_id: `${deleted_at}_${id}`,
    original_id: id,
    title,
    category,
    format: "md",
    original_filename: `${category} - ${title}.md`,
    deleted_at,
    expires_at: deleted_at + 30 * DAY,
    preview,
  };
}

/** Deterministic, so every reload of a state shows the same screen. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function activityFor(days: number, perDay: (i: number) => number): ActivityLog {
  const out: ActivityLog = { version: 1, seeded: true, days: {} };
  for (let i = 0; i < days; i++) {
    const edits = perDay(i);
    if (edits <= 0) continue;
    out.days[toLocalDateKey(new Date(Date.now() - i * DAY))] = {
      edits,
      created: Math.ceil(edits / 6),
      tasks_completed: Math.floor(edits / 3),
    };
  }
  return out;
}

function demo(): Dataset {
  return {
    shelves: [shelf("Work"), shelf("Personal"), shelf("Uncategorized")],
    notes: [
      note("d1", "Launch checklist", "Work", [task("Write release notes", true), task(`Update screenshots ${due(1)} #release`)], 2 * MIN),
      note("d2", "Standup", "Work", [line("Yesterday: fixed the ordered-list bug."), line("Blocked: nothing.")], HOUR),
      note("d3", "Groceries", "Personal", [task("Oat milk"), task("Coffee beans", true)], 2 * HOUR),
      note("d4", "Ideas", "Uncategorized", [line("A weekly review of unchecked tasks. #ideas")], 3 * HOUR),
    ],
    trash: [trashItem("d5", "Old meeting notes", "Work", "Agenda · Decisions · Follow-ups", 2 * DAY)],
    activity: activityFor(60, (i) => (i % 3 === 0 ? 0 : 1 + (i % 5))),
  };
}

/**
 * Realistic worst values, spread across rows the way real data is. Limits: tags 32 characters
 * (`TAG_TOKEN_RE`), shelf names 24 when created and 28 when renamed, unbounded from a folder import;
 * titles and task text unbounded.
 */
function worst(): Dataset {
  const longShelf = "Customer feedback from enterprise onboarding"; // a folder imported as a shelf
  const renamedShelf = "Quarterly planning & reviews"; // 28, the rename limit
  const compoundShelf = "Benachrichtigungsarchiv"; // no break opportunity
  const email = "bartholomew.fitzgerald@northwind-industries-holdings.example.com";
  const url = "https://example.com/workspaces/acme/projects/q3-launch/docs/9f8e7d6c5b4a?tab=comments&filter=unresolved";
  const twelveTags =
    "#design #frontend #q3 #urgent #needs-review #customer-feedback-from-enterpri #legal #board #finance #ops #launch #v12";

  return {
    shelves: [
      shelf(renamedShelf),
      shelf(compoundShelf),
      shelf("Q3"),
      shelf(longShelf),
      shelf("Daily"),
      shelf("Uncategorized"),
    ],
    notes: [
      note(
        "w1",
        "Q3 Board Deck — FINAL (revised) v12 [approved by legal]",
        renamedShelf,
        [
          line(twelveTags),
          task(`Send the signed NDA to ${email} before the board meeting ${due(-3)} #legal`),
          task(`Review ${url} ${due(0)}`),
          task(`Benachrichtigungseinstellungen und Datenschutzgrundverordnungskonformität prüfen ${due(2)} #customer-feedback-from-enterpri`),
          task("Book the room", true),
        ],
        4 * MIN,
        { is_pinned: true },
      ),
      note("w2", "Jo", "Q3", [task(`Call Jo ${due(1)}`)], 40 * MIN),
      note("w3", "", compoundShelf, [line("")], 2 * HOUR),
      note(
        "w4",
        "Benachrichtigungseinstellungen überarbeiten",
        compoundShelf,
        [task(`Entwurf an das Team ${due(9)}`), task("Feedback einarbeiten")],
        5 * HOUR,
        { is_pinned: true },
      ),
      note(
        "w5",
        "Đặng Thị Ngọc Hân · 1:1",
        longShelf,
        [task(`Gửi lại bản ghi cuộc họp cho Ngọc Hân ${due(-1)} #ops`), line("Ghi chú: ưu tiên phản hồi của khách hàng")],
        DAY,
      ),
      note("w6", "نور الهدى عبد الرحمن", longShelf, [task("مراجعة العقد قبل الاجتماع #legal")], 2 * DAY),
      note("w7", "IMG_20250914_183022_HDR_portrait_edited_edited.HEIC", "Uncategorized", [line("![](attachments/IMG_20250914_183022_HDR_portrait_edited_edited.HEIC)")], 45 * DAY),
      note("w8", "<script>alert(1)</script> &amp; **bold**", "Uncategorized", [task("Escape me <b>once</b> &amp; only once")], 3 * 365 * DAY),
      note(
        "w9",
        "Weekly review",
        "Daily",
        Array.from({ length: 9 }, (_, i) => task(`Follow up item ${i + 1} ${i < 2 ? due(-i - 5) : ""}`.trim())),
        3 * DAY,
      ),
      note("w10", "Settled ideas", renamedShelf, [line("Put away")], 10 * DAY, { is_settled: true }),
    ],
    trash: [
      trashItem("w11", url, longShelf, "Notes from the onboarding call with the enterprise team: access requests, SSO, the CSV import that timed out twice, and the three follow-ups nobody owns yet.", 29 * DAY),
      trashItem("w12", "", compoundShelf, "", 3 * HOUR),
      trashItem("w13", "Jo", "Q3", "Call Jo", 20 * MIN),
    ],
    activity: activityFor(154, (i) => (i < 147 ? 3 + ((i * 37) % 19) + (i === 4 ? 312 : 0) : 0)),
  };
}

function empty(): Dataset {
  return { shelves: [shelf("Uncategorized")], notes: [], trash: [], activity: { version: 1, seeded: true, days: {} } };
}

function one(): Dataset {
  return {
    shelves: [shelf("Work"), shelf("Uncategorized")],
    notes: [note("o1", "Standup", "Work", [task(`Send the notes ${due(0)} #team`)], 5 * MIN)],
    trash: [trashItem("o2", "Old agenda", "Work", "Agenda", HOUR)],
    activity: activityFor(1, () => 1),
  };
}

function huge(): Dataset {
  const rand = seeded(1284);
  const clients = ["Northwind", "Contoso", "Fabrikam", "Tailspin", "Wingtip", "Litware", "Adatum", "Proseware"];
  const shelves = Array.from({ length: 40 }, (_, i) => shelf(`${clients[i % clients.length]} ${String(Math.floor(i / clients.length) + 1).padStart(2, "0")}`));
  const tags = Array.from({ length: 60 }, (_, i) => `topic-${i + 1}`);
  const notes = Array.from({ length: 1284 }, (_, i) => {
    const s = shelves[Math.floor(rand() * shelves.length)].name;
    const t1 = tags[Math.floor(rand() * tags.length)];
    const t2 = tags[Math.floor(rand() * tags.length)];
    return note(
      `h${i}`,
      `Meeting notes ${i + 1}`,
      s,
      [task(`Follow up ${i + 1} ${due(Math.floor(rand() * 40) - 10)} #${t1}`), task(`Draft reply #${t2}`, rand() > 0.5), task("Share the summary")],
      Math.floor(rand() * 200) * DAY + i * MIN,
      i % 9 === 0 ? { lane: "doing" } : i % 5 === 0 ? { lane: "done" } : {},
    );
  });
  const trash = Array.from({ length: 200 }, (_, i) => trashItem(`ht${i}`, `Deleted note ${i + 1}`, shelves[i % 40].name, "Agenda · Decisions", (i % 29) * DAY + HOUR));
  return { shelves: [...shelves, shelf("Uncategorized")], notes, trash, activity: activityFor(154, () => 5 + Math.floor(rand() * 60)) };
}

function priority(): Dataset {
  const sub = (text: string) => ({ ...task(text), indent: "  " });
  return {
    shelves: [shelf("Work"), shelf("Home"), shelf("Uncategorized")],
    notes: [
      note(
        "p1",
        "Release 1.3",
        "Work",
        [
          task(`Fix the crash on resume ${due(0)} !high #bug`),
          task(`Write the changelog ${due(3)}`),
          task("Rotate the signing key !high"),
          sub("Tell Yasin first"),
          task(`Rename the old settings key ${due(-2)} !low`),
          task("Tidy the icons !low"),
          task("Book the demo room !high", true),
        ],
        3 * MIN,
        { is_pinned: true },
      ),
      note(
        "p2",
        "Home",
        "Home",
        [
          task("Pay the electricity bill !HIGH"),
          task("Call the plumber"),
          task(`Return the parcel ${due(1)}`),
          task("Sort the photos !low"),
          line("A plain line with !high is just text."),
        ],
        40 * MIN,
      ),
      note(
        "p3",
        "Not marks",
        "Uncategorized",
        [
          task("Run `grep !high` in the logs"),
          task("Ship it!high, not a mark"),
          task("The !highest bar"),
          task("First wins: !low then !high"),
        ],
        2 * HOUR,
      ),
    ],
    trash: [],
    activity: activityFor(30, (i) => (i % 2 ? 2 : 0)),
  };
}

function board(): Dataset {
  const txt: Partial<NoteItem> = { format: "txt" };
  return {
    shelves: [shelf("Work"), shelf("Side project"), shelf("Home"), shelf("Uncategorized")],
    notes: [
      note("b1", "Launch checklist", "Work", [task("Write release notes", true), task("Record the demo", true), task(`Update screenshots ${due(1)} #release`), task("Tag v1.3")], 20 * MIN, { lane: "doing" }),
      note("b2", "Hiring loop: backend", "Work", [task(`Send the take-home ${due(0)} !high`), line("Panel: Mina, Tanvir.")], 2 * HOUR, { lane: "doing" }),
      note("b3", "Standup", "Work", [line("Yesterday: fixed the ordered-list bug."), line("Today: the Board layout.")], 30 * MIN),
      note("b4", "Q3 planning", "Work", [line("Themes: speed, sync, the Board."), task("Collect estimates #planning")], 5 * HOUR),
      note("b5", "Shopping list", "Home", [line("batteries (AA)"), line("light bulbs"), line("a new kettle")], 7 * HOUR, txt),
      note("b6", "Release notes v1.2.6", "Work", [task("Low-end mode", true), task("FLIP animations", true), task("GVFS guard", true)], 3 * DAY, { lane: "done" }),
      note("b7", "Bug bash", "Work", [task("Sheet resize on 125%", true), task("Dock pill flicker", true)], 4 * DAY, { lane: "done" }),
      note("b8", "Beta feedback", "Side project", [task("Group by shelf"), task("Reply to everyone #beta")], 2 * DAY, { lane: "blocked" }),
      note("b9", "Landing page copy", "Side project", [line("Plain notes, on a grid, in files you own."), task("Pricing FAQ")], 1 * HOUR, { lane: "doing" }),
    ],
    trash: [],
    activity: activityFor(30, (i) => (i % 4 === 0 ? 0 : 2 + (i % 3))),
  };
}

export function dataset(name: DatasetName): Dataset {
  lineSeq = 0;
  return { demo, worst, empty, one, huge, priority, board }[name]();
}
