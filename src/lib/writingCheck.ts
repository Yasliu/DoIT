import type { AppSettings, WritingBlockInput, WritingDialect, WritingLint } from "../api/tauriBridge";

export const WRITING_DIALECTS: readonly WritingDialect[] = [
  "american",
  "british",
  "canadian",
  "australian",
  "indian",
] as const;

export const WRITING_DIALECT_LABELS: Record<WritingDialect, string> = {
  american: "US",
  british: "UK",
  canadian: "CA",
  australian: "AU",
  indian: "IN",
};

export interface WritingConfig {
  enabled: boolean;
  spelling: boolean;
  grammar: boolean;
  dialect: WritingDialect;
}

export interface TextRun {
  node: Text;
  start: number;
  end: number;
}

export interface ExtractedBlock {
  blockId: number;
  element: Node;
  text: string;
  ignoredRanges: Array<[number, number]>;
  runs: TextRun[];
}

export interface ResolvedLint {
  lint: WritingLint;
  range: Range;
}

export interface UnderlineRect {
  key: string;
  kind: "spelling" | "grammar";
  left: number;
  top: number;
  width: number;
}

export interface SelectionInspection {
  match?: ResolvedLint;
  selectedWord?: string;
  rect: DOMRect;
}

const IGNORED_BLOCK_SELECTOR = "pre.md-pre, .md-figure, .md-hr, img.md-img";
const IGNORED_INLINE_SELECTOR =
  "code.md-code, span.md-tag, span.md-due, span.md-prio, sup.md-footnote-ref, span.md-fn-badge, span.md-cb, pre.md-pre, .md-figure";
const BLOCK_ELEMENT_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TD",
  "TH",
  "TR",
  "UL",
]);

export function writingConfigFromSettings(settings: Partial<AppSettings> | null | undefined): WritingConfig {
  const rawDialect = settings?.writing_dialect;
  const dialect: WritingDialect = WRITING_DIALECTS.includes(rawDialect as WritingDialect)
    ? (rawDialect as WritingDialect)
    : "american";
  return {
    enabled: settings?.writing_checks_enabled ?? false,
    spelling: settings?.writing_check_spelling ?? true,
    grammar: settings?.writing_check_grammar ?? true,
    dialect,
  };
}

export function parseVocabularyInput(raw: string): string[] {
  const parts = raw.split(/[,\n\r]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const cleaned = part.trim().replace(/\s+/g, " ");
    if (!cleaned || cleaned.length > 100) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(cleaned);
  }
  return out;
}

function isIgnoredElement(el: Element): boolean {
  return el.matches(IGNORED_BLOCK_SELECTOR);
}

function hasIgnoredInlineAncestor(node: Text, boundaryRoot: Node | null, body: HTMLElement): boolean {
  let cur = node.parentElement;
  while (cur && cur !== boundaryRoot && cur !== body) {
    if (cur.matches(IGNORED_INLINE_SELECTOR) || cur.getAttribute("contenteditable") === "false") {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function scanInlineIgnoredTokens(text: string, out: Array<[number, number]>) {
  const pushRegex = (re: RegExp, groupIdx = 0) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const full = m[groupIdx];
      if (!full) continue;
      const offset = groupIdx === 0 ? 0 : m[0].indexOf(full);
      const start = m.index + Math.max(0, offset);
      out.push([start, start + full.length]);
    }
  };

  pushRegex(/https?:\/\/[^\s)>\]]+/g);
  pushRegex(/(?:^|[\s(["'])(www\.[^\s)>\]]+)/g, 1);
  pushRegex(/[^\s@<(["']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
  pushRegex(/(?:^|[\s(["'])(#[A-Za-z0-9_-]+)/g, 1);
  pushRegex(/(?:^|[\s(["'])(@[A-Za-z0-9_-]+)/g, 1);
  pushRegex(/(?:^|[\s(["'])(!(?:high|low))\b/gi, 1);
  pushRegex(/:[a-z0-9_+-]+:/gi);
}

function collectTextSegments(node: Node, segments: Text[][]) {
  if (node.nodeType === Node.TEXT_NODE) {
    segments[segments.length - 1].push(node as Text);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (el.tagName === "BR") {
    segments.push([]);
    return;
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    collectTextSegments(child, segments);
  }
}

export function extractEditableBlocks(body: HTMLElement): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  let nextId = 0;

  const pushBlock = (anchor: Node, rootNodes: Node[], boundaryRoot: Node | null) => {
    const segments: Text[][] = [[]];
    for (const root of rootNodes) {
      collectTextSegments(root, segments);
    }

    for (const textNodes of segments) {
      let text = "";
      const runs: TextRun[] = [];
      const ignoredRanges: Array<[number, number]> = [];

      for (const tNode of textNodes) {
        const val = tNode.data;
        if (!val) continue;
        const start = text.length;
        const end = start + val.length;
        text += val;
        runs.push({ node: tNode, start, end });
        if (hasIgnoredInlineAncestor(tNode, boundaryRoot, body)) {
          ignoredRanges.push([start, end]);
        }
      }

      if (text.trim().length === 0 || runs.length === 0) continue;

      scanInlineIgnoredTokens(text, ignoredRanges);
      ignoredRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

      blocks.push({
        blockId: nextId++,
        element: anchor,
        text,
        ignoredRanges,
        runs,
      });
    }
  };

  let looseNodes: Node[] = [];
  const flushLoose = () => {
    if (looseNodes.length > 0) {
      pushBlock(looseNodes[0], looseNodes, body);
      looseNodes = [];
    }
  };

  for (let child = body.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      if (el.tagName === "BR") {
        flushLoose();
        continue;
      }
      if (isIgnoredElement(el)) {
        flushLoose();
        continue;
      }
      if (el.classList.contains("md-tablewrap")) {
        flushLoose();
        el.querySelectorAll("th, td").forEach((cell) => {
          pushBlock(cell, [cell], cell);
        });
        continue;
      }
      if (BLOCK_ELEMENT_TAGS.has(el.tagName)) {
        flushLoose();
        pushBlock(el, [el], el);
        continue;
      }
    }
    looseNodes.push(child);
  }
  flushLoose();

  return blocks;
}

export function toWritingRequestInputs(blocks: ExtractedBlock[]): WritingBlockInput[] {
  return blocks.map((b) => ({
    block_id: b.blockId,
    text: b.text,
    ignored_ranges: b.ignoredRanges,
  }));
}

export function resolveLintRange(block: ExtractedBlock, lint: WritingLint): Range | null {
  if (lint.start < 0 || lint.end <= lint.start || lint.end > block.text.length) {
    return null;
  }

  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  const checkConnected = block.element.isConnected;

  for (const run of block.runs) {
    if (checkConnected && !run.node.isConnected) return null;
    if (!startNode && lint.start >= run.start && lint.start < run.end) {
      startNode = run.node;
      startOffset = lint.start - run.start;
    }
    if (!endNode && lint.end > run.start && lint.end <= run.end) {
      endNode = run.node;
      endOffset = lint.end - run.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  if (startOffset > startNode.data.length || endOffset > endNode.data.length) return null;

  const range = document.createRange();
  try {
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
  } catch {
    return null;
  }

  if (range.toString() !== lint.text) return null;
  return range;
}

export function isResolvedLintStillValid(item: ResolvedLint): boolean {
  const { range, lint } = item;
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) return false;
  try {
    return range.toString() === lint.text;
  } catch {
    return false;
  }
}

export function applyLintReplacement(range: Range, replacement: string, body: HTMLElement): boolean {
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return false;

  const sel = window.getSelection();
  body.focus({ preventScroll: true });

  if (range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
    const textNode = range.startContainer as Text;
    const start = range.startOffset;
    const end = range.endOffset;
    textNode.data = textNode.data.slice(0, start) + replacement + textNode.data.slice(end);
    const caret = start + replacement.length;
    if (sel) {
      const nextRange = document.createRange();
      nextRange.setStart(textNode, caret);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    return true;
  }

  range.deleteContents();
  const inserted = document.createTextNode(replacement);
  range.insertNode(inserted);
  if (sel) {
    const nextRange = document.createRange();
    nextRange.setStart(inserted, replacement.length);
    nextRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextRange);
  }
  body.normalize();
  return true;
}

function resolveContainerAndScale(body: HTMLElement) {
  const bodyRect = body.getBoundingClientRect();
  const host =
    body.parentElement && body.parentElement.classList.contains("writing-host")
      ? body.parentElement
      : body;
  const hostRect = host.getBoundingClientRect();
  const rawScaleX = body.offsetWidth > 0 ? bodyRect.width / body.offsetWidth : 1;
  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0.05 ? rawScaleX : 1;
  const rawScaleY = body.offsetHeight > 0 ? bodyRect.height / body.offsetHeight : scaleX;
  const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0.05 ? rawScaleY : scaleX;
  return { hostRect, scaleX, scaleY };
}

export function computeUnderlineRects(body: HTMLElement, resolved: ResolvedLint[]): UnderlineRect[] {
  if (resolved.length === 0 || !body.isConnected) return [];
  const { hostRect, scaleX, scaleY } = resolveContainerAndScale(body);
  const out: UnderlineRect[] = [];

  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i];
    if (!isResolvedLintStillValid(item)) continue;

    const startEl =
      item.range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (item.range.startContainer as Element)
        : item.range.startContainer.parentElement;
    const tableWrap = startEl?.closest(".md-tablewrap") as HTMLElement | null;
    const clipRect = tableWrap && body.contains(tableWrap) ? tableWrap.getBoundingClientRect() : null;

    const clientRects = Array.from(item.range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    const merged: Array<{ left: number; right: number; bottom: number }> = [];

    for (const r of clientRects) {
      let left = r.left;
      let right = r.right;
      if (clipRect) {
        left = Math.max(left, clipRect.left);
        right = Math.min(right, clipRect.right);
        if (right - left <= 0.5) continue;
      }
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev.bottom - r.bottom) < 2 && left - prev.right <= 2.5) {
        prev.right = Math.max(prev.right, right);
        prev.bottom = Math.max(prev.bottom, r.bottom);
      } else {
        merged.push({ left, right, bottom: r.bottom });
      }
    }

    for (let j = 0; j < merged.length; j++) {
      const m = merged[j];
      const left = (m.left - hostRect.left) / scaleX;
      const width = Math.max(4, (m.right - m.left) / scaleX);
      const top = Math.max(0, (m.bottom - hostRect.top) / scaleY - 2);
      out.push({
        key: `${item.lint.block_id}:${item.lint.start}:${item.lint.end}:${i}:${j}`,
        kind: item.lint.kind,
        left,
        top,
        width,
      });
    }
  }

  return out;
}

export function hitTestResolvedLints(resolved: ResolvedLint[], clientX: number, clientY: number): ResolvedLint | null {
  for (const item of resolved) {
    if (!isResolvedLintStillValid(item)) continue;
    const rects = Array.from(item.range.getClientRects());
    for (const r of rects) {
      if (
        r.width > 0 &&
        clientX >= r.left - 1 &&
        clientX <= r.right + 1 &&
        clientY >= r.top - 2 &&
        clientY <= r.bottom + 4
      ) {
        return item;
      }
    }
  }
  return null;
}

function comparePoints(n1: Node, o1: number, n2: Node, o2: number): number {
  const a = document.createRange();
  a.setStart(n1, o1);
  a.collapse(true);
  const b = document.createRange();
  b.setStart(n2, o2);
  b.collapse(true);
  return a.compareBoundaryPoints(Range.START_TO_START, b);
}

export function findLintAtSelection(resolved: ResolvedLint[], body: HTMLElement): SelectionInspection | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const selRange = sel.getRangeAt(0);
  if (!body.contains(selRange.startContainer) || !body.contains(selRange.endContainer)) {
    return null;
  }

  for (const item of resolved) {
    if (!isResolvedLintStillValid(item)) continue;
    try {
      const lr = item.range;
      const overlaps = selRange.collapsed
        ? comparePoints(lr.startContainer, lr.startOffset, selRange.startContainer, selRange.startOffset) <= 0 &&
          comparePoints(selRange.startContainer, selRange.startOffset, lr.endContainer, lr.endOffset) <= 0
        : comparePoints(selRange.startContainer, selRange.startOffset, lr.endContainer, lr.endOffset) < 0 &&
          comparePoints(lr.startContainer, lr.startOffset, selRange.endContainer, selRange.endOffset) < 0;

      if (overlaps) {
        const rect = lr.getClientRects()[0] ?? lr.getBoundingClientRect();
        return {
          match: item,
          selectedWord: item.lint.kind === "spelling" ? item.lint.text : undefined,
          rect,
        };
      }
    } catch {
      /* ignore detached range edge cases */
    }
  }

  if (!selRange.collapsed) {
    const raw = selRange.toString().trim();
    if (raw && raw.length <= 60 && !raw.includes("\n") && !raw.includes("\r") && /\p{L}/u.test(raw)) {
      const rect = selRange.getClientRects()[0] ?? selRange.getBoundingClientRect();
      return { selectedWord: raw, rect };
    }
  }

  return null;
}
