import { useEffect, type MutableRefObject } from "react";
import type { NoteItem } from "../api/tauriBridge";

/**
 * Keeps an open sheet's draft in step with what changes the note while the sheet is open: its
 * menu (settling, the shelf), the Board (the lane), the MD/Text switch's Undo (the format), and
 * the file version the next save writes over. The sheet saves `{...draft, ...patch}`, so without
 * this its next keystroke would put the old value back.
 */
export function useDraftFollowsNote(
  note: NoteItem,
  draftRef: MutableRefObject<NoteItem>,
  setDraft: (draft: NoteItem) => void,
) {
  const follow = (patch: Partial<NoteItem>, redraw = true) => {
    draftRef.current = { ...draftRef.current, ...patch };
    if (redraw) setDraft(draftRef.current);
  };
  // One effect per field, so only a field the note changed is copied into the draft.
  useEffect(() => {
    if (!!draftRef.current.is_settled !== !!note.is_settled) follow({ is_settled: note.is_settled });
  }, [note.is_settled]);
  useEffect(() => {
    if (draftRef.current.category !== note.category) follow({ category: note.category });
  }, [note.category]);
  useEffect(() => {
    if (draftRef.current.lane !== note.lane) follow({ lane: note.lane });
  }, [note.lane]);
  useEffect(() => {
    if ((draftRef.current.format ?? "md") !== (note.format ?? "md")) follow({ format: note.format });
  }, [note.format]);
  useEffect(() => {
    if (draftRef.current.file_version !== note.file_version) follow({ file_version: note.file_version }, false);
  }, [note.file_version]);
}
