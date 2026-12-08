import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useMemo, useState } from "react";
import {
  CheckCircleIcon as CircleCheck,
  ArrowsOutIcon as Maximize2,
  ArrowUUpLeftIcon as Undo2,
} from "@phosphor-icons/react";
import type { NoteItem } from "../api/tauriBridge";
import { fontStack } from "../api/tauriBridge";
import { accentFor, cleanText, cx, densityOf, edgeOpacity, relativeShort, stripDate } from "../lib/text";
import { previewMarkup, previewText, openExternalUrl } from "../lib/format";
import { extractNoteTags } from "../lib/tags";
import { pick, text } from "../platform";
import { ImageLightbox } from "./ImageLightbox";
import { useHideBrokenImages } from "../hooks/useHideBrokenImages";

interface NoteTileProps {
  note: NoteItem;
  shelves: string[];
  pressed: boolean;
  dragging: boolean;
  landed: boolean;
  reorderTarget?: boolean;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onArm: (event: ReactPointerEvent, note: NoteItem) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onContextMenu?: (event: React.MouseEvent, note: NoteItem) => void;
  /** Settles the note, or brings a settled one back. */
  onToggleSettled?: (note: NoteItem) => void;
  onSelectTag?: (tag: string) => void;
  /** Board view: Alt+ArrowLeft / Alt+ArrowRight moves a focused note across lanes. */
  onMoveLane?: (note: NoteItem, delta: -1 | 1) => void;
}

function NoteTileComponent({
  note,
  shelves,
  pressed,
  dragging,
  landed,
  reorderTarget,
  onOpen,
  onArm,
  onToggleItem,
  onContextMenu,
  onToggleSettled,
  onSelectTag,
  onMoveLane,
}: NoteTileProps) {
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const density = densityOf(note);
  const accent = accentFor(note.category, shelves);

  const rawMode = note.format === "txt";
  const empty = note.content.every((item) => item.text.trim().length === 0);
  const preview = useMemo(() => (rawMode ? null : previewMarkup(note.content)), [note.content, rawMode]);
  const noteTags = useMemo(() => extractNoteTags(note), [note.title, note.content]);
  const [previewEl, setPreviewEl] = useState<HTMLElement | null>(null);
  useHideBrokenImages(previewEl);
  const previewMax = Math.max(40, density.lines * 34);
  const total = note.content.filter((item) => item.is_todo).length;
  const done = note.content.filter((item) => item.is_todo && item.completed).length;
  const progress =
    total > 0
      ? pick(`${done}/${total} done`, `${done} of ${total} done`)
      : pick(`${note.content.length} line${note.content.length === 1 ? "" : "s"}`, "");

  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`Open note: ${cleanText(note.title) || "Untitled"}`}
      data-note-id={note.id}
      data-pressed={pressed || undefined}
      data-dragging={dragging || undefined}
      onPointerDown={(event) => onArm(event, note)}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu?.(event, note);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (onMoveLane && event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          event.stopPropagation();
          onMoveLane(note, event.key === "ArrowLeft" ? -1 : 1);
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(note, event.currentTarget.getBoundingClientRect());
        }
      }}
      style={{
        minHeight: density.minHeight,
      }}
      className={cx(
        "card group relative flex flex-col h-full min-w-[190px] p-[17px] text-left outline-none",
        density.span,
        landed && "landed",
        reorderTarget && "ring-1 ring-white/50 !bg-white/[0.09] scale-[1.01] !shadow-[0_0_20px_rgba(255,255,255,0.12)]",
      )}
    >
      <span
        className="strip"
        style={{ backgroundColor: accent, opacity: edgeOpacity(note.last_edited) }}
        aria-hidden="true"
      />
      <span className="pointer-events-none absolute bottom-0 left-[2px] top-0 flex w-[18px] items-center justify-center overflow-hidden z-10">
        <span className="strip-label font-mono text-white/90">{stripDate(note.last_edited)}</span>
      </span>

      {(() => {
        const rawImages = (note.media_urls && note.media_urls.length > 0)
          ? note.media_urls
          : (note.media_url ? [note.media_url] : []);
        const images = rawImages.filter((img) => img && typeof img === "string" && img.trim().length > 0);
        if (images.length === 0) return null;

        if (images.length === 1) {
          return (
            <div className="relative mb-3.5 h-[135px] w-full overflow-hidden rounded-[12px] bg-black/40 border border-white/[0.08] shadow-sm">
              <img
                src={images[0]}
                alt=""
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
              />
            </div>
          );
        }

        if (images.length === 2) {
          return (
            <div className="relative mb-3.5 grid grid-cols-2 gap-1.5 h-[135px] w-full overflow-hidden rounded-[12px]">
              {images.map((img, i) => (
                <div key={i} className="h-full w-full overflow-hidden rounded-[8px] bg-black/40 border border-white/[0.08]">
                  <img
                    src={img}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                    onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                  />
                </div>
              ))}
            </div>
          );
        }

        if (images.length === 3) {
          return (
            <div className="relative mb-3.5 grid grid-cols-2 gap-1.5 h-[135px] w-full overflow-hidden rounded-[12px]">
              <div className="h-full w-full overflow-hidden rounded-[8px] bg-black/40 border border-white/[0.08]">
                <img
                  src={images[0]}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                  onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                />
              </div>
              <div className="grid grid-rows-2 gap-1.5 h-full w-full">
                <div className="h-full w-full overflow-hidden rounded-[8px] bg-black/40 border border-white/[0.08]">
                  <img
                    src={images[1]}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                    onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                  />
                </div>
                <div className="h-full w-full overflow-hidden rounded-[8px] bg-black/40 border border-white/[0.08]">
                  <img
                    src={images[2]}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                    onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                  />
                </div>
              </div>
            </div>
          );
        }

        // 4 or more images: 2x2 Bento grid with +N counter on the 4th item
        return (
          <div className="relative mb-3.5 grid grid-cols-2 gap-1.5 h-[135px] w-full overflow-hidden rounded-[12px]">
            {images.slice(0, 4).map((img, i) => (
              <div key={i} className="relative h-[64px] w-full overflow-hidden rounded-[8px] bg-black/40 border border-white/[0.08]">
                <img
                  src={img}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover opacity-95 group-hover:scale-[1.02] transition-transform duration-200 ease-[var(--ease-out)]"
                  onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                />
                {i === 3 && images.length > 4 && (
                  <div className="absolute inset-0 bg-black/70 backdrop-blur-[2px] flex items-center justify-center font-mono text-[10.5px] font-semibold text-white/95">
                    +{images.length - 3}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })()}

      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {note.is_pinned && (
            <span
              className="mt-[8px] size-[4px] shrink-0 rounded-full bg-white/85"
              aria-label="Pinned"
            />
          )}
          <h3
            className="min-w-0 flex-1 text-[14px] tracking-[-0.014em] text-ink-1"
            style={{
              fontWeight: 560,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
              lineHeight: "20px",
              maxHeight: 40,
            }}
          >
            {cleanText(note.title) || "Untitled"}
          </h3>
        </div>
        {onToggleSettled && !note.source_path && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSettled(note);
            }}
            data-slot="settle-tick"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity p-1 rounded-md text-ink-4 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
            title={note.is_settled ? "Bring back to its shelf" : "Settle: put away, search still finds it"}
            aria-label={note.is_settled ? "Bring note back" : "Settle note"}
          >
            {note.is_settled ? <Undo2 size={13} /> : <CircleCheck size={13} />}
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen(note, e.currentTarget.getBoundingClientRect(), true);
          }}
          className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-md text-ink-4 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
          title="Open note maximized"
          aria-label="Open note maximized"
        >
          <Maximize2 size={13} />
        </button>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {empty ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-4">{text.openNoteToWrite}</p>
        ) : rawMode ? (
          /* Text Mode note: the file exactly as the user sees it when the tile is opened */
          <pre
            ref={setPreviewEl}
            className="md-preview-raw mt-2.5 overflow-hidden"
            style={{ maxHeight: previewMax }}
          >
            {previewText(note.content)}
          </pre>
        ) : (
          /* MD Mode note: the rendered document (headings, tables, tasks, images) */
          <div
            ref={setPreviewEl}
            className="md-preview mt-2.5 overflow-hidden"
            style={{ maxHeight: previewMax, fontFamily: fontStack(note.font_family) }}
            onPointerDown={(event) => {
              if ((event.target as HTMLElement).closest(".md-cb, img.md-img, span.md-tag")) event.stopPropagation();
            }}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              const tagEl = target.closest("span.md-tag") as HTMLElement | null;
              if (tagEl && onSelectTag) {
                const tag = tagEl.getAttribute("data-tag");
                if (tag) {
                  event.stopPropagation();
                  event.preventDefault();
                  onSelectTag(tag);
                  return;
                }
              }
              const img = target.closest("img.md-img") as HTMLImageElement | null;
              if (img) {
                event.stopPropagation();
                event.preventDefault();
                setPreviewImage(img.src);
                return;
              }
              const link = (event.target as HTMLElement).closest("a.md-link") as HTMLAnchorElement | null;
              if (link) {
                event.stopPropagation();
                event.preventDefault();
                const href = link.getAttribute("href");
                if (href) openExternalUrl(href);
                return;
              }
              const cb = (event.target as HTMLElement).closest(".md-cb");
              if (!cb) return;
              event.stopPropagation();
              const boxes = Array.from(event.currentTarget.querySelectorAll(".md-cb"));
              const id = preview?.taskIds[boxes.indexOf(cb)];
              if (id) onToggleItem(note, id);
            }}
            dangerouslySetInnerHTML={{ __html: preview?.html ?? "" }}
          />
        )}
        {previewImage && <ImageLightbox src={previewImage} onClose={() => setPreviewImage(null)} />}
        {/* The footer: tag pills on the left, progress and time pushed right. On a narrow tile the
            meta wraps onto its own line, still right-aligned. */}
        <div data-slot="card-meta" className="mt-auto flex flex-wrap items-center gap-1.5">
          {noteTags.slice(0, 3).map((tag) => (
            <button
              key={tag}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectTag?.(tag);
              }}
              title={`Filter by #${tag}`}
              className="ui-card-tag"
            >
              <span data-slot="tag-hash">#</span>
              {tag}
            </button>
          ))}
          {noteTags.length > 3 && (
            <span className="ui-card-tag-more" title={noteTags.slice(3).map((t) => `#${t}`).join(" ")}>
              +{noteTags.length - 3}
            </span>
          )}
          <span data-slot="card-stamp" className="ml-auto flex shrink-0 items-center pl-1.5">
            {progress && (
              <>
                <span>{progress}</span>
                <span data-slot="card-stamp-dot" aria-hidden="true">·</span>
              </>
            )}
            <span data-slot="card-time">{relativeShort(note.last_edited)}</span>
          </span>
        </div>
      </div>
    </article>
  );
}

export const NoteTile = React.memo(NoteTileComponent);
