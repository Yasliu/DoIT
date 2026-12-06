import { XIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { TextIcon } from "./ShelfIcon";
import { createPortal } from "react-dom";
import { Btn, Glyph } from "./controls";

export interface ToastItem {
  /** A new id is a new toast: it rises in again and its rule drains from full. */
  id: number;
  message: string;
  /** One button after the message, such as undo. */
  action?: { label: string; run: () => void };
}

interface ToastProps {
  /** The toast on screen; when it becomes null, the last one sinks away the way it came. */
  toast: ToastItem | null;
  onDismiss: () => void;
  /** How long it stays; a rule under it drains over this time. */
  ms?: number;
}

const LEAVE_MS = 140;

/** One line at the bottom of the window, like a shell's status message. */
export function Toast({ toast, onDismiss, ms = 6200 }: ToastProps) {
  const [shown, setShown] = useState(toast);
  if (toast && toast !== shown) setShown(toast);
  const leaving = !toast && shown !== null;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setShown(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  if (!shown) return null;

  return createPortal(
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-10 z-[140] flex justify-center px-4">
      <div
        key={shown.id}
        data-leaving={leaving || undefined}
        // Its undo has already expired (the canvas forgets what it would restore).
        inert={leaving}
        className="tm-layer tm-pop graph-frame pointer-events-auto relative flex h-12 max-w-[560px] items-center gap-[2ch] pl-[2.5ch] pr-[1ch]"
        style={{ transitionDuration: leaving ? `${LEAVE_MS}ms` : "180ms" }}
      >
        <span className="min-w-0 truncate">{shown.message}</span>
        {shown.action && (
          <Btn
            onClick={() => {
              shown.action?.run();
              onDismiss();
            }}
          >
            {shown.action.label.toLowerCase()}
          </Btn>
        )}
        <Glyph label="Dismiss" size="sm" onClick={onDismiss}>
          <TextIcon icon={XIcon} />
        </Glyph>
        <span
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-px origin-left bg-graph-accent"
          style={{ animation: `tm-drain ${ms}ms linear forwards` }}
        />
      </div>
    </div>,
    document.body,
  );
}
