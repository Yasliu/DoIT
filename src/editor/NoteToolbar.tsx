import { ListChecksIcon, SmileyIcon, TextBIcon, TextItalicIcon } from "@phosphor-icons/react";
import { HeadingSelect } from "../components/HeadingSelect";
import { InsertMenu, type InsertActions } from "../components/InsertMenu";
import { applyHeading } from "../lib/format";
import { cx } from "../lib/text";
import type { NoteEditor } from "./useNoteEditor";

/** How big the toolbar is drawn: the dock's, the sheet's (roomy or tight), or a maximised note's. */
export type ToolbarSize = "dock" | "tight" | "sheet" | "large";

const BUTTON: Record<ToolbarSize, string> = { dock: "!size-6.5", tight: "!size-6.5", sheet: "!size-7", large: "!size-8.5" };
const ICON: Record<ToolbarSize, number> = { dock: 12, tight: 11.5, sheet: 12.5, large: 14.5 };

/** The writing tools a Markdown note has: heading, bold, italic, checklist, insert, emoji. */
export function NoteToolbar({ editor, actions, size }: { editor: NoteEditor; actions: InsertActions; size: ToolbarSize }) {
  const button = cx("icon-btn cursor-pointer shrink-0", BUTTON[size]);
  const icon = ICON[size];
  const rule = <span className={cx("h-3.5 w-px shrink-0 bg-[var(--l-border)]", size === "tight" ? "mx-0" : "mx-0.5")} />;
  return (
    <>
      <HeadingSelect
        compact={size === "dock" || size === "tight"}
        large={size === "large"}
        editorRef={editor.bodyRef}
        onSelect={(level) => editor.run((ed) => applyHeading(ed, level))}
      />
      {rule}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.format("bold")}
        aria-label="Bold"
        title="Bold (Ctrl+B)"
        data-active={editor.bold || undefined}
        className={button}
      >
        <TextBIcon size={icon} weight="bold" />
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.format("italic")}
        aria-label="Italic"
        title="Italic (Ctrl+I)"
        data-active={editor.italic || undefined}
        className={button}
      >
        <TextItalicIcon size={icon} weight="bold" />
      </button>
      {rule}
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={actions.onInsertTask}
        aria-label="Checklist"
        title="Checklist (Ctrl+L)"
        className={button}
      >
        <ListChecksIcon size={icon} weight="bold" />
      </button>
      <InsertMenu
        editorRef={editor.bodyRef}
        actions={actions}
        large={size === "large"}
        compact={size === "dock" || size === "tight"}
        onOpenChange={(isOpen) => {
          if (isOpen) editor.closeEmojiPicker();
        }}
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => editor.toggleEmojiPicker(e.currentTarget.getBoundingClientRect())}
        aria-label="Emoji"
        title="Emoji (or type :name)"
        data-active={Boolean(editor.emojiAnchor) || undefined}
        className={button}
      >
        <SmileyIcon size={icon} weight="bold" />
      </button>
    </>
  );
}
