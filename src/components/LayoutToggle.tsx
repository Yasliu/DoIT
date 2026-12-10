import { KanbanIcon, SquaresFourIcon } from "@phosphor-icons/react";

export type CanvasLayout = "shelf" | "board";

interface LayoutToggleProps {
  value: CanvasLayout;
  onChange: (next: CanvasLayout) => void;
}

const OPTIONS: ReadonlyArray<{ value: CanvasLayout; label: string; Icon: typeof SquaresFourIcon }> = [
  { value: "shelf", label: "By shelf", Icon: SquaresFourIcon },
  { value: "board", label: "Board", Icon: KanbanIcon },
];

/** Two-way canvas layout switcher in the Modern canvas header (`By shelf | Board`), a segmented pill. */
export function LayoutToggle({ value, onChange }: LayoutToggleProps) {
  return (
    <div role="radiogroup" aria-label="Canvas layout" data-slot="segmented" className="ui-pill">
      {OPTIONS.map(({ value: opt, label, Icon }) => {
        const checked = value === opt;
        return (
          <button
            key={opt}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => !checked && onChange(opt)}
            className="ui-pill-option"
          >
            {checked && <span className="ui-pill-thumb" />}
            <span className="ui-pill-label">
              <Icon size={14} />
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
