import { SHELF_NAME_MAX } from "../../api/tauriBridge";
import { useMemo, useState, type ReactNode } from "react";
import {
  FolderPlusIcon as FolderPlus,
} from "@phosphor-icons/react";
import { cleanText } from "../../lib/text";
import { FIRST_SHELF_LINE, ModernPalette, SEARCH_FIELD, type PaletteItem } from "./ModernPalette";
import { shelfIcon } from "./ModernSpotlight";

/** A shelf the user chose; `created` when it is a new shelf that has to be made first. */
export interface ShelfChoice {
  shelf: string;
  created: boolean;
}

interface ModernShelfPickerProps {
  label: string;
  placeholder: string;
  icon: ReactNode;
  /** What Enter does, for the hint ("create", "move"). */
  enterLabel: string;
  shelves: string[];
  /** Starts highlighted. */
  current?: string | null;
  /** Not offered (the shelf a note is already on). */
  exclude?: string;
  onClose: () => void;
  onPick: (choice: ShelfChoice) => void;
  subbar?: ReactNode;
  /** Keys the dialog handles itself while the field has focus (the subbar's); true when used. */
  onKey?: (event: React.KeyboardEvent<HTMLInputElement>) => boolean;
  /** A second action on the highlighted shelf, run by Ctrl+`key` or its footer button. */
  secondary?: { label: string; icon: ReactNode; key: string; run: (choice: ShelfChoice) => void };
}

/** Pick a shelf from the keyboard: type to filter, or type a new name to make that shelf. */
export function ModernShelfPicker(props: ModernShelfPickerProps) {
  const { shelves, exclude, onPick, secondary } = props;
  const [query, setQuery] = useState("");
  // A name typed here becomes a new shelf: never longer than one can be.
  const q = query.trim().slice(0, SHELF_NAME_MAX);

  const items = useMemo<PaletteItem[]>(() => {
    const ordered = [...shelves.filter((s) => s.toLowerCase() !== "uncategorized"), "Uncategorized"].filter(
      (s) => s.toLowerCase() !== exclude?.toLowerCase(),
    );
    const list: PaletteItem[] = ordered
      .filter((shelf) => cleanText(shelf).toLowerCase().includes(q.toLowerCase()))
      .map((shelf) => ({
        key: shelf,
        section: "Shelf",
        icon: shelfIcon(shelf),
        label: cleanText(shelf),
        run: () => onPick({ shelf, created: false }),
      }));
    const exists = shelves.some((shelf) => cleanText(shelf).toLowerCase() === q.toLowerCase());
    if (q && !exists) {
      list.push({
        key: `new:${q}`,
        section: "Shelf",
        icon: <FolderPlus size={16} />,
        label: `New shelf “${q}”`,
        run: () => onPick({ shelf: q, created: true }),
      });
    }
    return list;
  }, [shelves, exclude, q, onPick]);

  const choiceOf = (active: PaletteItem | undefined): ShelfChoice | null =>
    active ? (active.key.startsWith("new:") ? { shelf: q, created: true } : { shelf: active.key, created: false }) : null;

  return (
    <ModernPalette
      label={props.label}
      placeholder={props.placeholder}
      icon={props.icon}
      enterLabel={props.enterLabel}
      query={query}
      onQuery={setQuery}
      items={items}
      initialKey={props.current && shelves.includes(props.current) ? props.current : undefined}
      onClose={props.onClose}
      subbar={props.subbar}
      anchorSelector={SEARCH_FIELD}
      topSelector={FIRST_SHELF_LINE}
      empty="No shelves to choose"
      onKey={(e, active) => {
        if (props.onKey?.(e)) return true;
        if (!secondary || !e.ctrlKey || e.key.toLowerCase() !== secondary.key) return false;
        e.preventDefault();
        const choice = choiceOf(active);
        if (choice) secondary.run(choice);
        return true;
      }}
      footer={(active) => {
        if (!secondary) return null;
        const choice = choiceOf(active);
        return (
          <button type="button" disabled={!choice} onClick={() => choice && secondary.run(choice)} className="ui-palette-action">
            {secondary.icon}
            {secondary.label}
            <kbd>Ctrl {secondary.key.toUpperCase()}</kbd>
          </button>
        );
      }}
    />
  );
}
