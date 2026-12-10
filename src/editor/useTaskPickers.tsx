import { useState, type ReactNode } from "react";
import { AnchoredMenu } from "../components/AnchoredMenu";
import { DueDatePicker } from "../components/DueDatePicker";
import { setTaskLinePriority } from "../lib/format";
import type { TaskPriority } from "../lib/taskPriority";
import type { NoteEditor } from "./useNoteEditor";

const PRIORITIES: { id: TaskPriority; label: string }[] = [
  { id: "high", label: "High" },
  { id: "normal", label: "Normal" },
  { id: "low", label: "Low" },
];

interface DueTarget {
  /** The line's date chip, when it has one. */
  element: HTMLElement | null;
  dueDate: string | null;
  anchor: DOMRect;
  /** The task a new date goes on, when the caret may be on another line. */
  task?: HTMLElement;
}

export interface TaskPickers {
  /** A task line's date: its chip's, or a new one at the end of that line. */
  dueForTask: (task: HTMLElement, anchor: DOMRect) => void;
  /** The date on the caret's line, from a toolbar or menu; `fallback` places it with no caret. */
  dueForCaretLine: (fallback?: DOMRect) => void;
  /** A date chip that was clicked in the text. */
  dueForChip: (info: { element: HTMLElement; currentDue: string | null; rect: DOMRect }) => void;
  priorityForTask: (task: HTMLElement, anchor: DOMRect) => void;
  /** The open picker, to render once beside the editor. */
  element: ReactNode;
}

/** The due date picker and priority menu a note's task lines open, for any editor that shows them. */
export function useTaskPickers(editor: NoteEditor): TaskPickers {
  const [due, setDue] = useState<DueTarget | null>(null);
  const [priority, setPriority] = useState<{ task: HTMLElement; anchor: DOMRect } | null>(null);

  const applyDue = (next: string | null) => {
    if (!due) return;
    if (!due.element && due.task?.isConnected) {
      // The editor dates the caret's line, so the caret goes to the end of that task first.
      const end = document.createRange();
      end.selectNodeContents(due.task);
      end.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(end);
    }
    editor.applyDueDate(due.element, next);
  };

  const current = (priority?.task.getAttribute("data-prio") as TaskPriority | null) ?? "normal";

  return {
    dueForTask: (task, anchor) => {
      const chip = task.querySelector<HTMLElement>("span.md-due");
      setDue({ element: chip, dueDate: chip?.getAttribute("data-due") ?? null, anchor, task });
    },
    dueForCaretLine: (fallback) => {
      const info = editor.inspectActiveDueDate();
      setDue({ element: info.element, dueDate: info.dueDate, anchor: info.rect ?? fallback ?? new DOMRect(120, 120, 40, 24) });
    },
    dueForChip: (info) => setDue({ element: info.element, dueDate: info.currentDue, anchor: info.rect }),
    priorityForTask: (task, anchor) => setPriority({ task, anchor }),
    element: (
      <>
        {due && <DueDatePicker anchor={due.anchor} value={due.dueDate} onSelect={applyDue} onClose={() => setDue(null)} />}
        {priority && (
          <AnchoredMenu
            anchor={priority.anchor}
            width={160}
            label="Priority"
            onClose={() => setPriority(null)}
            items={PRIORITIES.map((p) => ({
              key: p.id,
              label: p.label,
              checked: p.id === current,
              onSelect: () => {
                if (!priority.task.isConnected || p.id === current) return;
                setTaskLinePriority(priority.task, p.id);
                editor.input();
              },
            }))}
          />
        )}
      </>
    ),
  };
}
