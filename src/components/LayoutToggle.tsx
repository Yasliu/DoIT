import { KanbanIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { cx } from "../lib/text";

export type CanvasLayout = "shelf" | "board";

interface LayoutToggleProps {
  value: CanvasLayout;
  onChange: (next: CanvasLayout) => void;
}

const OPTIONS: ReadonlyArray<{ value: CanvasLayout; label: string; Icon: typeof SquaresFourIcon }> = [
  { value: "shelf", label: "By shelf", Icon: SquaresFourIcon },
  { value: "board", label: "Board", Icon: KanbanIcon },
];

/** Two-way canvas layout switcher in the Modern canvas header (`By shelf | Board`). */
export function LayoutToggle({ value, onChange }: LayoutToggleProps) {
  return (
    <div
      role="radiogroup"
      aria-label="Canvas layout"
      data-slot="segmented"
      className="flex h-9 items-center rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--l-canvas)] p-0.5"
    >
      {OPTIONS.map(({ value: opt, label, Icon }) => {
        const checked = value === opt;
        return (
          <button
            key={opt}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => !checked && onChange(opt)}
            className={cx(
              "relative flex h-full items-center gap-1.5 rounded-[var(--r-sm)] px-2.5 text-[12.5px] font-medium transition-colors duration-150 cursor-pointer",
              checked ? "ui-segmented-thumb text-ink-1" : "text-ink-3 hover:text-ink-1",
            )}
          >
            <Icon size={14} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
