// @vitest-environment happy-dom
import { act, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import { useWorkspace } from "../hooks/useWorkspace";
import { useNoteEditor } from "./useNoteEditor";

const { api, handlers } = vi.hoisted(() => ({
  api: {
    getNotes: vi.fn(async (): Promise<unknown[]> => []),
    getShelves: vi.fn(async () => []),
    saveNote: vi.fn(async (note: unknown) => note),
  },
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("../api/tauriBridge", async (original) => ({ ...(await original<object>()), tauriApi: api }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async (event: string, cb: (ev: { payload: unknown }) => void) => {
      handlers.set(event, cb);
      return () => handlers.delete(event);
    },
  }),
}));

const line = (text: string) => [{ id: "i0", text, is_todo: false, completed: false }];

// The dock panel's editor, wired as TrayCompanion wires it: the open note is the workspace's active
// note, and its sync version goes to the editor.
function DockEditor({ id }: { id: string }) {
  const { notes, setActiveNoteId, syncVersions, patch } = useWorkspace();
  useEffect(() => setActiveNoteId(id), [id, setActiveNoteId]);
  const note = notes.find((n) => n.id === id) ?? null;
  const titleRef = useRef<HTMLInputElement | null>(null);
  const editor = useNoteEditor({
    note,
    edit: (changes) => note && patch({ ...note, ...changes }),
    titleRef,
    syncVersion: note ? (syncVersions[note.id] ?? 0) : 0,
  });
  return <div data-testid="body" ref={editor.attachBody} />;
}

it("the dock panel's editor shows a change made outside DoIT to the note it has open", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const v1: NoteItem = {
    id: "d1",
    title: "Groceries",
    content: line("oat milk"),
    category: "Home",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    file_version: "v1",
  };
  api.getNotes.mockResolvedValue([v1]);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<DockEditor id="d1" />));
  const body = host.querySelector('[data-testid="body"]')!;
  expect(body.textContent).toContain("oat milk");

  // Another app (a sync client, an editor, an agent) rewrites the file while the dock shows it.
  const v2: NoteItem = { ...v1, content: line("oat milk and bread"), file_version: "v2" };
  act(() => handlers.get("workspace-external-sync")?.({ payload: { added: [], updated: [v2], removed_ids: [] } }));

  expect(body.textContent).toContain("oat milk and bread");
  expect(api.saveNote).not.toHaveBeenCalled();
  act(() => root.unmount());
  host.remove();
});
