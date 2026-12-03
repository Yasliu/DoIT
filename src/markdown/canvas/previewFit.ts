import { useLayoutEffect } from "react";

interface PendingEntry {
  lines: number;
  extra: number;
}

interface CachedStyle {
  minHeight: string;
  clipPath: string;
}

const pendingBatch = new Map<HTMLElement, PendingEntry>();
const cachedStyle = new WeakMap<HTMLElement, CachedStyle>();
let microtaskQueued = false;

function flushBatch(): void {
  microtaskQueued = false;
  if (pendingBatch.size === 0) return;
  const entries = [...pendingBatch.entries()];
  pendingBatch.clear();

  const measured: Array<{
    el: HTMLElement;
    blocks: Block[];
    targetMinHeight: string;
    room: number;
  }> = [];

  // Read phase 1: measure every pending preview before writing any layout styles.
  for (const [el, { lines, extra }] of entries) {
    if (!el.isConnected) continue;
    const box = el.getBoundingClientRect();
    // Layout px, whatever transform a press or drag puts on the card.
    const scale = el.offsetHeight ? box.height / el.offsetHeight : 0;
    if (!scale) continue;
    const blocks = measure(el, box.top, scale);
    const content = blocks.reduce((end, block) => Math.max(end, block.bottom), 0);
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const targetMinHeight = `${Math.min(content, lines * lineHeight + extra)}px`;
    measured.push({ el, blocks, targetMinHeight, room: 0 });
  }

  // Write phase 1: update minHeight only when changed.
  for (const item of measured) {
    const prev = cachedStyle.get(item.el);
    const curMin = prev?.minHeight ?? item.el.style.minHeight;
    if (curMin !== item.targetMinHeight) {
      item.el.style.minHeight = item.targetMinHeight;
      cachedStyle.set(item.el, {
        minHeight: item.targetMinHeight,
        clipPath: prev?.clipPath ?? item.el.style.clipPath,
      });
    }
  }

  // Read phase 2: one shared layout pass across all cards after minHeight writes.
  for (const item of measured) {
    item.room = item.el.clientHeight;
  }

  // Write phase 2: update clipPath only when changed.
  for (const item of measured) {
    const cut = cleanCut(item.blocks, item.room);
    const targetClipPath = cut === null ? "" : `inset(0 0 ${item.room - cut}px 0)`;
    const prev = cachedStyle.get(item.el);
    const curClip = prev?.clipPath ?? item.el.style.clipPath;
    if (curClip !== targetClipPath) {
      item.el.style.clipPath = targetClipPath;
      cachedStyle.set(item.el, {
        minHeight: prev?.minHeight ?? item.targetMinHeight,
        clipPath: targetClipPath,
      });
    }
  }
}

function scheduleMicrotask(el: HTMLElement, lines: number, extra: number): void {
  pendingBatch.set(el, { lines, extra });
  if (!microtaskQueued) {
    microtaskQueued = true;
    queueMicrotask(flushBatch);
  }
}

/**
 * A card's preview: as tall as its note up to a cap of `lines` lines (plus `extra` px for figures),
 * stretched to fill a card its grid row made taller, and cut after the last line that fits whole.
 */
export function useFitPreview(el: HTMLElement | null, lines: number, extra: number): void {
  useLayoutEffect(() => {
    if (!el) return;
    let resizeTimer = 0;
    let ignoreNextResize = false;

    const clearClipOnResize = () => {
      const prev = cachedStyle.get(el);
      const curClip = prev?.clipPath ?? el.style.clipPath;
      if (curClip !== "") {
        el.style.clipPath = "";
        cachedStyle.set(el, {
          minHeight: prev?.minHeight ?? el.style.minHeight,
          clipPath: "",
        });
      }
    };

    const scheduleAfterResize = () => {
      clearClipOnResize();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0;
        scheduleMicrotask(el, lines, extra);
      }, 140);
    };

    // The box resizes with its card; blocks resize as fonts load and figures draw.
    const resized = new ResizeObserver(() => {
      if (ignoreNextResize) {
        ignoreNextResize = false;
        return;
      }
      scheduleAfterResize();
    });

    const observe = () => {
      resized.disconnect();
      ignoreNextResize = true;
      resized.observe(el);
      for (const child of el.children) resized.observe(child);
    };

    const replaced = new MutationObserver(() => {
      observe();
      scheduleMicrotask(el, lines, extra);
    });

    scheduleMicrotask(el, lines, extra);
    observe();
    replaced.observe(el, { childList: true });
    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      pendingBatch.delete(el);
      resized.disconnect();
      replaced.disconnect();
    };
  }, [el, lines, extra]);
}

/** A block of the preview in px from its top; text blocks can be cut between their lines. */
export interface Block {
  top: number;
  bottom: number;
  /** Where its first line starts, past padding, and how tall each line is; null for a figure, table or image. */
  lines: { start: number; height: number } | null;
}

/**
 * Where a preview `room` px tall should end so no line shows cut in half: after the last block that
 * fits, or after the last whole line of a text block that runs past the edge. A figure or table
 * that does not fit is left out whole. Null when everything fits.
 */
export function cleanCut(blocks: Block[], room: number): number | null {
  const slack = 0.5;
  if (blocks.every((block) => block.bottom <= room + slack)) return null;
  let cut = 0;
  for (const block of [...blocks].sort((a, b) => a.top - b.top)) {
    if (block.bottom <= room + slack) {
      cut = Math.max(cut, block.bottom);
      continue;
    }
    if (block.top < room && block.lines && block.lines.height > 0) {
      const whole = Math.floor((room - block.lines.start + slack) / block.lines.height);
      if (whole > 0) cut = block.lines.start + whole * block.lines.height;
    }
    break;
  }
  // Nothing fits whole (one tall figure, say): show what there is room for.
  return cut > 0 ? cut : room;
}

const NOT_TEXT = ".md-figure, .md-tablewrap, .md-pre, pre, table, hr, .md-hr";

function measure(el: HTMLElement, top: number, scale: number): Block[] {
  const at = (rect: DOMRect) => ({ top: (rect.top - top) / scale, bottom: (rect.bottom - top) / scale });
  const children = [...el.children] as HTMLElement[];
  if (children.length === 0) {
    // Plain text (the raw preview): one block of lines.
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    if (!rect.height) return [];
    const { top: start, bottom } = at(rect);
    return [{ top: start, bottom, lines: { start, height: parseFloat(getComputedStyle(el).lineHeight) } }];
  }
  return children.map((child) => {
    const { top: start, bottom } = at(child.getBoundingClientRect());
    const text = !child.matches(NOT_TEXT) && !child.querySelector(`img, ${NOT_TEXT}`);
    const style = getComputedStyle(child);
    const height = parseFloat(style.lineHeight);
    const lines = text && height > 0 ? { start: start + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.borderTopWidth) || 0), height } : null;
    return { top: start, bottom, lines };
  });
}
