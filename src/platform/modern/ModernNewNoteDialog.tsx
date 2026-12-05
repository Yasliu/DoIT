import { FileArrowDownIcon, NotePencilIcon, SparkleIcon, XIcon } from "@phosphor-icons/react";
import type { UserTemplate } from "../../api/tauriBridge";
import type { NoteTemplate } from "../../lib/templates";
import { useTemplateChoice } from "../../hooks/useTemplateChoice";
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

/**
 * New note: pick its shelf and a starter template, or import a file. Focus stays in the field:
 * arrows pick the shelf, Tab picks the template, Enter creates; every chip also takes a click.
 */
export function ModernNewNoteDialog({
  shelves,
  current,
  userTemplates = [],
  onDeleteTemplate,
  onClose,
  onCreate,
  onImportFile,
}: ModernNewNoteDialogProps) {
  const choice = useTemplateChoice(userTemplates, onDeleteTemplate);
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <ModernShelfPicker
      label="New note"
      placeholder="New note in…"
      icon={<NotePencilIcon size={17} />}
      enterLabel="create"
      shelves={shelves}
      current={current}
      onClose={onClose}
      onKey={choice.onKey}
      onPick={({ shelf, created }) => onCreate(shelf, created, choice.selected.id !== "blank" ? choice.selected : undefined)}
      subbar={
        <div className="border-t border-[var(--l-border)] px-4 py-2">
          <div role="radiogroup" aria-label="Template" className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden="true" className="mr-1 flex items-center gap-1 text-[11px] font-medium text-ink-3">
              <SparkleIcon size={12} />
              Template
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
                    data-active={active || undefined}
                    title={tpl.description}
                    className="ui-template-pill"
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
                      className="-ml-1 mr-0.5 rounded-full p-0.5 text-ink-3 hover:text-ink-1 cursor-pointer"
                    >
                      <XIcon size={10} />
                    </button>
                  )}
                </span>
              );
            })}
          <span aria-hidden="true" className="ml-auto flex shrink-0 items-center gap-3.5 pl-2 text-[12px] text-ink-3">
            <span>
              <kbd>Tab</kbd> template
            </span>
            {choice.canRemove && (
              <span>
                <kbd>Ctrl Shift ⌫</kbd> remove
              </span>
            )}
          </span>
          </div>
          <span aria-live="polite" className="sr-only">
            Template: {choice.selected.name}
          </span>
        </div>
      }
      secondary={{
        label: "Import a file here",
        icon: <FileArrowDownIcon size={14} />,
        key: "o",
        run: ({ shelf, created }) => onImportFile(shelf, created),
      }}
    />
  );
}
