import { useMemo, useState } from "react";
import type { UserTemplate } from "../../api/tauriBridge";
import { mergeTemplates, type NoteTemplate } from "../../lib/templates";
import { ShelfPicker } from "./ShelfPicker";

interface NewNoteDialogProps {
  shelves: string[];
  current: string | null;
  userTemplates?: UserTemplate[];
  onDeleteTemplate?: (id: string) => void;
  onClose: () => void;
  onCreate: (shelf: string, created: boolean, template?: NoteTemplate) => void;
  onImportFile: (shelf: string, created: boolean) => void;
}

export function NewNoteDialog({
  shelves,
  current,
  userTemplates = [],
  onDeleteTemplate,
  onClose,
  onCreate,
  onImportFile,
}: NewNoteDialogProps) {
  const templates = useMemo(() => mergeTemplates(userTemplates), [userTemplates]);
  const [selectedId, setSelectedId] = useState("blank");
  const selectedTemplate = templates.find((t) => t.id === selectedId) ?? templates[0];

  return (
    <ShelfPicker
      title="new note"
      placeholder="new note in…"
      shelves={shelves}
      current={current}
      onClose={onClose}
      onPick={({ shelf, created }) =>
        onCreate(shelf, created, selectedTemplate && selectedTemplate.id !== "blank" ? selectedTemplate : undefined)
      }
      subbar={
        <div className="tm-rule-b flex flex-wrap items-center gap-1.5 px-[2ch] py-2 text-[11.5px]">
          <span className="mr-1 text-graph-muted">template:</span>
          {templates.map((tpl) => {
            const active = tpl.id === selectedId;
            return (
              <span key={tpl.id} className="inline-flex items-center">
                <button
                  type="button"
                  onClick={() => setSelectedId(tpl.id)}
                  title={tpl.description}
                  className={`border px-1.5 py-0.5 transition-colors ${
                    active
                      ? "border-[var(--graph-accent)] bg-invert text-background font-medium"
                      : "border-[var(--graph-line)] text-graph-muted hover:text-foreground"
                  }`}
                >
                  {tpl.name}
                </button>
                {!tpl.builtin && onDeleteTemplate && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (selectedId === tpl.id) setSelectedId("blank");
                      onDeleteTemplate(tpl.id);
                    }}
                    title={`Remove template "${tpl.name}"`}
                    className="ml-0.5 px-1 text-graph-muted hover:text-[var(--graph-danger)]"
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </div>
      }
      secondary={{ label: "import a file here", key: "o", run: ({ shelf, created }) => onImportFile(shelf, created) }}
    />
  );
}
