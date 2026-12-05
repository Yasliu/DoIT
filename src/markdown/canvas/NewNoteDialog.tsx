import type { UserTemplate } from "../../api/tauriBridge";
import type { NoteTemplate } from "../../lib/templates";
import { useTemplateChoice } from "../../hooks/useTemplateChoice";
import { Kbd } from "../ui";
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

/**
 * New note: pick its shelf and a starter template, or import a file. Focus stays in the field:
 * arrows pick the shelf, Tab picks the template, Enter creates; every chip also takes a click.
 */
export function NewNoteDialog({
  shelves,
  current,
  userTemplates = [],
  onDeleteTemplate,
  onClose,
  onCreate,
  onImportFile,
}: NewNoteDialogProps) {
  const choice = useTemplateChoice(userTemplates, onDeleteTemplate);
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <ShelfPicker
      title="new note"
      placeholder="new note in…"
      shelves={shelves}
      current={current}
      onClose={onClose}
      onKey={choice.onKey}
      onPick={({ shelf, created }) => onCreate(shelf, created, choice.selected.id !== "blank" ? choice.selected : undefined)}
      subbar={
        <div className="tm-rule-b px-[2ch] py-2 text-[11.5px]">
          <div role="radiogroup" aria-label="Template" className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden="true" className="mr-1 text-graph-muted">
              template:
            </span>
            {choice.templates.map((tpl) => {
              const active = tpl.id === choice.selected.id;
              return (
                <span key={tpl.id} className="inline-flex items-center">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    tabIndex={-1}
                    onMouseDown={keepFocus}
                    onClick={() => choice.select(tpl.id)}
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
                      tabIndex={-1}
                      onMouseDown={keepFocus}
                      onClick={(e) => {
                        e.stopPropagation();
                        choice.remove(tpl.id);
                      }}
                      title={`Remove template "${tpl.name}"`}
                      aria-label={`Remove template ${tpl.name}`}
                      className="ml-0.5 px-1 text-graph-muted hover:text-[var(--graph-danger)]"
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
          <span aria-hidden="true" className="ml-auto flex shrink-0 items-center gap-[2ch] pl-[1ch] text-graph-muted">
            <span>
              <Kbd keys="Tab" /> template
            </span>
            {choice.canRemove && (
              <span>
                <Kbd keys="Ctrl+Shift+Backspace" /> remove
              </span>
            )}
          </span>
          </div>
          <span aria-live="polite" className="sr-only">
            template: {choice.selected.name}
          </span>
        </div>
      }
      secondary={{ label: "import a file here", key: "o", run: ({ shelf, created }) => onImportFile(shelf, created) }}
    />
  );
}
