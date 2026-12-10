import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpenIcon as BookOpen, CheckIcon as Check, EyeSlashIcon as EyeSlash } from "@phosphor-icons/react";
import type { WritingMenuState } from "../editor/useWritingCheck";
import type { ResolvedLint } from "../lib/writingCheck";

interface WritingMenuProps {
  menu: WritingMenuState;
  onClose: () => void;
  onApplySuggestion: (replacement: string) => void;
  onAddVocabulary: (word: string) => void;
  onIgnore: (lint: ResolvedLint) => void;
}

const MENU_WIDTH = 248;

/** Context/quick-fix menu for spelling & grammar underlines and adding words to custom vocabulary. */
export function WritingMenu({
  menu,
  onClose,
  onApplySuggestion,
  onAddVocabulary,
  onIgnore,
}: WritingMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8)),
    top: Math.max(8, Math.min(menu.y, window.innerHeight - 200)),
  }));

  useLayoutEffect(() => {
    const height = menuRef.current?.offsetHeight ?? 180;
    const w = Math.min(MENU_WIDTH, window.innerWidth - 16);
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 8));
    const fitsBelow = menu.y + height <= window.innerHeight - 8;
    const top = fitsBelow
      ? Math.max(8, menu.y)
      : Math.max(8, Math.min(menu.y - height - 8, window.innerHeight - height - 8));
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      e.stopPropagation();
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLElement);
      const next = (idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const { lint, selectedWord } = menu;
  const vocabWord = (lint?.lint.kind === "spelling" ? lint.lint.text : selectedWord)?.trim();

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[105]"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label="Writing suggestions"
        className="ui-menu writing-menu"
        style={{ position: "fixed", left: pos.left, top: pos.top, width: MENU_WIDTH, zIndex: 110 }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {lint && (
          <div className="writing-menu-header">
            <div className="writing-menu-kind">
              <span className="writing-menu-dot" data-kind={lint.lint.kind} />
              <span>{lint.lint.kind === "spelling" ? "Spelling" : "Grammar"}</span>
            </div>
            <div className="writing-menu-message">{lint.lint.message}</div>
          </div>
        )}

        {lint && lint.lint.suggestions.length > 0 && (
          <div className="writing-menu-list">
            {lint.lint.suggestions.map((s, idx) => (
              <button
                key={`${s.replacement}:${idx}`}
                type="button"
                role="menuitem"
                className="ui-menu-item writing-menu-suggestion"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onApplySuggestion(s.replacement)}
              >
                <Check size={14} className="shrink-0" />
                <span className="truncate font-medium">{s.label || "(empty)"}</span>
              </button>
            ))}
          </div>
        )}

        {lint && lint.lint.kind === "spelling" && lint.lint.suggestions.length === 0 && (
          <div className="writing-menu-empty">No spelling suggestions</div>
        )}

        {(lint || vocabWord) && (lint?.lint.suggestions.length || lint?.lint.kind === "spelling") ? (
          <div className="my-1 border-t border-[var(--l-border)]" />
        ) : null}

        {vocabWord && (
          <button
            type="button"
            role="menuitem"
            className="ui-menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAddVocabulary(vocabWord)}
          >
            <BookOpen size={14} className="shrink-0" />
            <span className="truncate">Add &ldquo;{vocabWord}&rdquo; to vocabulary</span>
          </button>
        )}

        {lint && (
          <button
            type="button"
            role="menuitem"
            className="ui-menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onIgnore(lint)}
          >
            <EyeSlash size={14} className="shrink-0" />
            <span>Ignore in this note</span>
          </button>
        )}
      </div>
    </>,
    document.body,
  );
}
