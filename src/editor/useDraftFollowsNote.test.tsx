// @vitest-environment happy-dom
import { act, useRef, useState, type MutableRefObject } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import { useDraftFollowsNote } from "./useDraftFollowsNote";

it("an open sheet's draft takes the Markdown and lane an Undo brings back, and keeps its own typing", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const switchedToText: NoteItem = {
    id: "n1",
    title: "Plan",
    content: [],
    category: "Work",
    last_edited: 1,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    format: "txt",
  };
  let draftRef!: MutableRefObject<NoteItem>;
  function Sheet({ note }: { note: NoteItem }) {
    const [, setDraft] = useState(note);
    draftRef = useRef(note);
    useDraftFollowsNote(note, draftRef, setDraft);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Sheet note={switchedToText} />));

  // Typed in the sheet, not yet saved into the note.
  draftRef.current = { ...draftRef.current, title: "Plan, retitled" };
  act(() => root.render(<Sheet note={{ ...switchedToText, format: "md", lane: "doing" }} />));

  expect(draftRef.current).toMatchObject({ format: "md", lane: "doing", title: "Plan, retitled" });
  act(() => root.unmount());
});
