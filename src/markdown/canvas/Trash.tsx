import { useState } from "react";
import type { TrashItem } from "../../api/tauriBridge";
import { cleanText, relativeShort } from "../../lib/text";
import { Btn, Frame } from "../ui";

interface TrashProps {
  items: TrashItem[];
  onRestore: (trashId: string) => void;
  onDeleteForever: (trashId: string) => void;
  onEmptyTrash: () => void;
}

function daysLeft(expiresAt: number): number {
  return Math.max(1, Math.ceil((expiresAt - Date.now()) / 86_400_000));
}

export function Trash({ items, onRestore, onDeleteForever, onEmptyTrash }: TrashProps) {
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  return (
    <div className="h-full overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
      <div className="mx-auto w-full max-w-[960px] px-12 pb-32 pt-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold leading-tight">Trash</h1>
            <p className="mt-1 text-[13px] text-graph-muted">
              Deleted notes stay recoverable for 30 days before permanent removal.
            </p>
          </div>

          {items.length > 0 && (
            <div className="flex items-center gap-2">
              {confirmEmpty ? (
                <>
                  <Btn onClick={() => setConfirmEmpty(false)}>cancel</Btn>
                  <Btn
                    variant="danger"
                    onClick={() => {
                      onEmptyTrash();
                      setConfirmEmpty(false);
                    }}
                  >
                    delete {items.length} forever
                  </Btn>
                </>
              ) : (
                <Btn variant="danger" onClick={() => setConfirmEmpty(true)}>
                  empty trash
                </Btn>
              )}
            </div>
          )}
        </header>

        <div className="mt-10">
          <Frame title="recoverable notes" meta={items.length > 0 ? `${items.length}` : undefined} className="p-6 pt-8">
            {items.length === 0 ? (
              <p className="py-6 text-[13px] text-graph-muted">
                Trash is empty. Notes you delete wait here for 30 days before removal.
              </p>
            ) : (
              <div className="divide-y divide-[var(--graph-faint)]">
                {items.map((item) => {
                  const title = cleanText(item.title) || "untitled";
                  return (
                    <div
                      key={item.trash_id}
                      className="flex flex-wrap items-center justify-between gap-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-[1.5ch]">
                          <span className="truncate text-[13.5px] font-medium text-foreground">
                            {title}
                          </span>
                          <span className="text-[12px] text-graph-muted">
                            {cleanText(item.category) || "Uncategorized"}
                          </span>
                          <span className="text-[11.5px] text-graph-muted tabular-nums">
                            deleted {relativeShort(item.deleted_at)} · {daysLeft(item.expires_at)}d left
                          </span>
                        </div>
                        {item.preview && (
                          <p className="mt-1 truncate text-[12px] text-graph-muted">{item.preview}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <Btn onClick={() => onRestore(item.trash_id)}>restore</Btn>
                        <button
                          type="button"
                          onClick={() => onDeleteForever(item.trash_id)}
                          className="px-2 py-1 text-[12px] text-graph-muted transition-colors hover:text-[var(--graph-danger)]"
                        >
                          delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Frame>
        </div>
      </div>
    </div>
  );
}
