import { useMemo, useState } from "react";
import { FileDown, Sparkles, SquarePen, X } from "lucide-react";
import type { UserTemplate } from "../../api/tauriBridge";
import { mergeTemplates, type NoteTemplate } from "../../lib/templates";
import { ModernShelfPicker } from "./ModernShelfPicker";

interface ModernNewNoteDialogProps {
  shelves: string[];
  /** The shelf being viewed, which starts highlighted. */
  current: string | null;
  userTemplates?: UserTemplate[];
  onDeleteTemplate?: (id: string) => void;
  onClose: () => void;
  /** `created` is true when the shelf is new and has to be made first. */
  onCreate: (shelf: string, created: boolean, template?: NoteTemplate) => void;
  onImportFile: (shelf: string, created: boolean) => void;
}

/** New note: pick its shelf from the keyboard, optionally pick a starter template, or import a file. */
export function ModernNewNoteDialog({
  shelves,
  current,
  userTemplates = [],
  onDeleteTemplate,
  onClose,
  onCreate,
  onImportFile,
}: ModernNewNoteDialogProps) {
  const templates = useMemo(() => mergeTemplates(userTemplates), [userTemplates]);
  const [selectedId, setSelectedId] = useState<string>("blank");
  const selectedTemplate = templates.find((t) => t.id === selectedId) ?? templates[0];

  return (
    <ModernShelfPicker
      label="New note"
      placeholder="New note in…"
      icon={<SquarePen size={17} />}
      enterLabel="create"
      shelves={shelves}
      current={current}
      onClose={onClose}
      onPick={({ shelf, created }) =>
        onCreate(shelf, created, selectedTemplate && selectedTemplate.id !== "blank" ? selectedTemplate : undefined)
      }
      subbar={
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--l-border)] px-4 py-2">
          <span className="flex items-center gap-1 text-[11px] font-medium text-ink-3 mr-1">
            <Sparkles size={11.5} />
            Template
          </span>
          {templates.map((tpl) => {
            const active = tpl.id === selectedId;
            return (
              <span key={tpl.id} className="inline-flex items-center">
                <button
                  type="button"
                  onClick={() => setSelectedId(tpl.id)}
                  data-active={active || undefined}
                  title={tpl.description}
                  className="ui-template-pill"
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
                    className="-ml-1 mr-0.5 rounded-full p-0.5 text-ink-3 hover:text-ink-1 cursor-pointer"
                  >
                    <X size={10} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      }
      secondary={{
        label: "Import a file here",
        icon: <FileDown size={14} />,
        key: "o",
        run: ({ shelf, created }) => onImportFile(shelf, created),
      }}
    />
  );
}
