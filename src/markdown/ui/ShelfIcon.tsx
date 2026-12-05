import { SquaresFourIcon, type Icon } from "@phosphor-icons/react";
import { CATEGORY_ICONS, getDefaultCategoryIcon } from "../../lib/categoryIcons";
import { savedShelfIconName, useShelfMarks } from "../../lib/shelfMarks";
import { cn } from "@/lib/utils";

/** A Phosphor icon sized to the text it sits in, where this design used to draw a character. */
export function TextIcon({ icon: IconComponent, className }: { icon: Icon; className?: string }) {
  return <IconComponent size="1em" className={cn("inline-block shrink-0 align-[-0.125em]", className)} aria-hidden />;
}

/**
 * A shelf's icon, from the same icon set and the same saved choice as the default design, so a
 * shelf looks the same in both. `null` is every shelf (All notes). Sized to the text around it.
 */
export function ShelfIcon({ shelf, className }: { shelf: string | null | undefined; className?: string }) {
  useShelfMarks();
  const classes = cn("inline-block shrink-0 align-[-0.125em]", className);
  if (!shelf) return <SquaresFourIcon size="1em" className={classes} aria-hidden />;
  const name = savedShelfIconName(shelf) ?? getDefaultCategoryIcon(shelf);
  if (name === "dot") {
    return <span aria-hidden className={cn("inline-block size-[0.4em] shrink-0 rounded-full bg-current align-middle", className)} />;
  }
  const Icon = CATEGORY_ICONS[name] ?? CATEGORY_ICONS.Folder;
  return <Icon size="1em" className={classes} aria-hidden />;
}
