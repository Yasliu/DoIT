import { useState } from "react";
import { ArrowLeft, RotateCcw, Trash2 } from "lucide-react";
import type { TrashItem } from "../api/tauriBridge";
import { cleanText, relativeShort } from "../lib/text";

interface TrashPanelProps {
  items: TrashItem[];
  onBack: () => void;
  onRestore: (trashId: string) => void;
  onDeleteForever: (trashId: string) => void;
  onEmptyTrash: () => void;
}

function daysLeft(expiresAt: number): number {
  return Math.max(1, Math.ceil((expiresAt - Date.now()) / 86_400_000));
}

export function TrashPanel({
  items,
  onBack,
  onRestore,
  onDeleteForever,
  onEmptyTrash,
}: TrashPanelProps) {
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  return (
    <div className="ui-overview mx-auto w-full max-w-[900px] px-6 pb-24">
      <header className="ui-page-header ui-overview-header sticky top-0 z-20 -mx-6 flex h-14 items-center gap-2 px-6">
        <button type="button" onClick={onBack} className="ghost -ml-2" aria-label="Back to notes">
          <ArrowLeft size={16} />
          Notes
        </button>
        <h1 className="text-[15px] font-semibold text-ink-1">Trash</h1>
        <span className="hidden text-[12px] text-ink-3 sm:inline">
          · Kept for 30 days before automatic removal
        </span>

        {items.length > 0 && (
          <div className="ml-auto flex items-center gap-2">
            {confirmEmpty ? (
              <>
                <button
                  type="button"
                  onClick={() => setConfirmEmpty(false)}
                  className="btn h-8 px-2.5 text-[12px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onEmptyTrash();
                    setConfirmEmpty(false);
                  }}
                  className="btn h-8 bg-red-500/20 px-2.5 text-[12px] text-red-400 hover:bg-red-500/30"
                >
                  Delete {items.length} forever
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEmpty(true)}
                className="btn h-8 px-3 text-[12px] text-red-400 hover:bg-red-500/10"
              >
                <Trash2 size={13} />
                Empty trash
              </button>
            )}
          </div>
        )}
      </header>

      <div className="pt-4">
        {items.length === 0 ? (
          <div className="ui-overview-card flex flex-col items-start gap-2 py-12 text-left">
            <p className="text-[15px] font-medium text-ink-2">Trash is empty.</p>
            <p className="text-[12.5px] text-ink-3">
              Deleted notes wait safely here for 30 days in case you want them back.
            </p>
          </div>
        ) : (
          <div className="ui-overview-card divide-y divide-[var(--l-border,rgba(255,255,255,0.08))] p-0">
            {items.map((item) => {
              const title = cleanText(item.title) || "Untitled";
              const left = daysLeft(item.expires_at);
              return (
                <div
                  key={item.trash_id}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium text-ink-1">{title}</span>
                      <span className="ui-overview-badge">{cleanText(item.category) || "Uncategorized"}</span>
                      <span className="text-[11.5px] text-ink-3 tabular-nums">
                        deleted {relativeShort(item.deleted_at)} · {left}d left
                      </span>
                    </div>
                    {item.preview && (
                      <p className="mt-1 truncate text-[12px] text-ink-3">{item.preview}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onRestore(item.trash_id)}
                      className="btn h-8 px-2.5 text-[12px]"
                    >
                      <RotateCcw size={12.5} />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteForever(item.trash_id)}
                      className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                      aria-label={`Delete ${title} forever`}
                      title="Delete forever"
                    >
                      <Trash2 size={13.5} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
