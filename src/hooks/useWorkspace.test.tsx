// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import { useWorkspace, type Workspace } from "./useWorkspace";

const { api, handlers } = vi.hoisted(() => ({
  api: {
    getNotes: vi.fn(async (): Promise<unknown[]> => []),
    getShelves: vi.fn(async () => []),
    saveNote: vi.fn(async (note: unknown) => note),
    deleteNote: vi.fn(async () => undefined),
    updateNoteLane: vi.fn(async (): Promise<unknown> => null),
  },
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("../api/tauriBridge", () => ({ tauriApi: api }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async (event: string, cb: (ev: { payload: unknown }) => void) => {
      handlers.set(event, cb);
      return () => handlers.delete(event);
    },
  }),
}));

beforeEach(() => {
  api.saveNote.mockClear();
  handlers.clear();
});

it("does not save a deleted note again when its editor closes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const note = { id: "n1", title: "Standup", content: [], category: "Work", last_edited: 1 } as unknown as NoteItem;
  api.getNotes.mockResolvedValue([note]);
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace();
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));
  expect(workspace.notes).toEqual([note]);

  vi.useFakeTimers();
  act(() => workspace.remove(note.id));
  // The open sheet hands over its draft as it unmounts.
  act(() => workspace.patch({ ...note, title: "Standup, edited" }));
  vi.runAllTimers();
  expect(api.saveNote).not.toHaveBeenCalled();

  // Undo is the way back.
  act(() => workspace.restore(note));
  expect(api.saveNote).toHaveBeenCalledWith(note);
  vi.useRealTimers();
});

it("reloads a clean open note silently on external change, but pauses save and shows conflict when dirty", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const base: NoteItem = {
    id: "n2",
    title: "Plan",
    content: [{ id: "i0", text: "from disk v1", is_todo: false, completed: false }],
    category: "Work",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    file_version: "v1",
  };
  api.getNotes.mockResolvedValue([base]);
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace();
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));

  act(() => workspace.setActiveNoteId("n2"));
  const v2: NoteItem = {
    ...base,
    content: [{ id: "i0", text: "from disk v2", is_todo: false, completed: false }],
    file_version: "v2",
  };
  act(() => {
    handlers.get("workspace-external-sync")?.({ payload: { added: [], updated: [v2], removed_ids: [] } });
  });
  // Clean open note reloads silently and bumps syncVersion instead of raising a banner.
  expect(workspace.externalConflicts["n2"]).toBeUndefined();
  expect(workspace.syncVersions["n2"]).toBe(1);
  expect(workspace.notes[0].content[0].text).toBe("from disk v2");

  // Dirty open note: typing starts debounce timer, then external sync cancels timer and raises banner.
  vi.useFakeTimers();
  act(() => workspace.patch({ ...v2, title: "Plan (local edit)" }));
  const v3: NoteItem = {
    ...v2,
    content: [{ id: "i0", text: "from disk v3", is_todo: false, completed: false }],
    file_version: "v3",
  };
  act(() => {
    handlers.get("workspace-external-sync")?.({ payload: { added: [], updated: [v3], removed_ids: [] } });
  });
  vi.runAllTimers();
  expect(api.saveNote).not.toHaveBeenCalled();
  expect(workspace.externalConflicts["n2"]?.file_version).toBe("v3");
  vi.useRealTimers();
});

it("re-applies closed-note flag conflicts on disk note and toasts closed-note text collisions", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const base: NoteItem = {
    id: "n3",
    title: "Tasks",
    content: [{ id: "i0", text: "call sam", is_todo: true, completed: false }],
    category: "Work",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    file_version: "v1",
  };
  api.getNotes.mockResolvedValue([base]);
  const toasts: string[] = [];
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace({ onNotify: (m) => toasts.push(m) });
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));

  // Closed note settled while disk added another task: place/flag change should be re-applied cleanly.
  const diskWithNewTask: NoteItem = {
    ...base,
    content: [
      ...base.content,
      { id: "i1", text: "added outside", is_todo: true, completed: false },
    ],
    file_version: "v2",
  };
  act(() => workspace.patch({ ...base, is_settled: true }, true));
  const attemptedSettle = { ...base, is_settled: true };
  act(() => {
    handlers.get("note-save-conflict")?.({
      payload: { note_id: "n3", disk_note: diskWithNewTask, attempted_note: attemptedSettle },
    });
  });
  expect(workspace.notes[0].is_settled).toBe(true);
  expect(workspace.notes[0].content).toHaveLength(2);
  expect(api.saveNote).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "n3", is_settled: true, file_version: "v2" }),
  );
  expect(toasts).toHaveLength(0);

  // Closed note checkbox collision: keeps disk note and raises toast.
  const diskChecked: NoteItem = {
    ...diskWithNewTask,
    content: diskWithNewTask.content.map((c, idx) => (idx === 0 ? { ...c, completed: true } : c)),
    file_version: "v3",
  };
  act(() => {
    handlers.get("note-save-conflict")?.({
      payload: {
        note_id: "n3",
        disk_note: diskChecked,
        attempted_note: { ...diskWithNewTask, title: "Edited title" },
      },
    });
  });
  expect(toasts.some((t) => t.includes("just changed outside DoIT"))).toBe(true);
});

it("undoing a switch to Text brings back Markdown and the lane, keeping what was typed since", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const line = (text: string) => [{ id: "i0", text, is_todo: false, completed: false }];
  const note: NoteItem = {
    id: "n4",
    title: "Plan",
    content: line("before the switch"),
    category: "Work",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    format: "md",
    lane: "doing",
  };
  api.getNotes.mockResolvedValue([note]);
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace();
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));

  const asText = { ...note, format: "txt", lane: undefined };
  act(() => workspace.patch(asText));
  act(() => workspace.patch({ ...asText, content: line("typed in Text mode") }));
  act(() => void workspace.restoreMarkdown("n4", "doing"));

  const restored = workspace.notes.find((n) => n.id === "n4");
  expect(restored).toMatchObject({ format: "md", lane: "doing", content: line("typed in Text mode") });
});

it("a lane move takes only the lane from the backend, keeping a change whose save is still waiting", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const note: NoteItem = {
    id: "n5",
    title: "Plan",
    content: [],
    category: "Work",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    format: "md",
    lane: "doing",
    file_version: "v1",
  };
  api.getNotes.mockResolvedValue([note]);
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace();
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));

  // The sheet switches the note to Text; that save waits out its debounce. The backend's copy
  // still says Markdown when it answers the lane move.
  act(() => workspace.patch({ ...note, format: "txt" }));
  api.updateNoteLane.mockResolvedValueOnce({ ...note, lane: undefined, file_version: "v2" });
  await act(async () => workspace.moveLane("n5", null));

  expect(workspace.notes.find((n) => n.id === "n5")).toMatchObject({ format: "txt", lane: undefined, file_version: "v2" });
});

it("saves against the new version when a note's file changed on disk but the note did not", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const note = { id: "n9", title: "Shipped", content: [], category: "Work", last_edited: 1, file_version: "v1" } as unknown as NoteItem;
  api.getNotes.mockResolvedValue([note]);
  let workspace!: Workspace;
  const Probe = () => {
    workspace = useWorkspace();
    return null;
  };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));
  vi.useFakeTimers();

  const sync = (file_version: string) =>
    act(() => handlers.get("workspace-external-sync")?.({ payload: { added: [], updated: [], removed_ids: [], versions: [{ id: "n9", file_version }] } }));

  sync("v2");
  act(() => workspace.patch({ ...workspace.notes[0], title: "Shipped, edited" }));
  act(() => void vi.runAllTimers());
  expect(api.saveNote).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n9", file_version: "v2" }));

  // A save still waiting when the version moves goes out with the new one too.
  act(() => workspace.patch({ ...workspace.notes[0], title: "Shipped, edited again" }));
  sync("v3");
  act(() => void vi.runAllTimers());
  expect(api.saveNote).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Shipped, edited again", file_version: "v3" }));
  vi.useRealTimers();
});
