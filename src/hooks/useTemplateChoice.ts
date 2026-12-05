import { useMemo, useState } from "react";
import type { UserTemplate } from "../api/tauriBridge";
import { mergeTemplates, type NoteTemplate } from "../lib/templates";

export interface TemplateChoice {
  templates: NoteTemplate[];
  selected: NoteTemplate;
  select: (id: string) => void;
  /** Removes a template the user saved; the selection falls back to Blank. */
  remove: (id: string) => void;
  /** Whether the selected template is one the user saved, so it can be removed. */
  canRemove: boolean;
  /**
   * Keys for the dialog's search field, where focus stays: Tab and Shift+Tab cycle the templates,
   * Ctrl+Shift+Backspace removes the selected one (Ctrl+Backspace alone deletes a word). True when
   * the key was used.
   */
  onKey: (event: React.KeyboardEvent) => boolean;
}

/** The template a new note starts from, chosen with the mouse or without leaving the keyboard. */
export function useTemplateChoice(userTemplates: UserTemplate[], onDelete?: (id: string) => void): TemplateChoice {
  const templates = useMemo(() => mergeTemplates(userTemplates), [userTemplates]);
  const [selectedId, setSelectedId] = useState("blank");
  const selected = templates.find((t) => t.id === selectedId) ?? templates[0];
  const canRemove = Boolean(onDelete && !selected.builtin);

  const remove = (id: string) => {
    if (selectedId === id) setSelectedId("blank");
    onDelete?.(id);
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const at = templates.findIndex((t) => t.id === selected.id);
      const step = event.shiftKey ? -1 : 1;
      setSelectedId(templates[(at + step + templates.length) % templates.length].id);
      return true;
    }
    if (event.key === "Backspace" && event.ctrlKey && event.shiftKey && canRemove) {
      event.preventDefault();
      remove(selected.id);
      return true;
    }
    return false;
  };

  return { templates, selected, select: setSelectedId, remove, canRemove, onKey };
}
