import type { NoteItem } from "../api/tauriBridge";
import { tauriApi } from "../api/tauriBridge";
import { contentToMarkdown, getCachedImageSrc, markdownToHtml } from "./format";
import { cleanText } from "./text";

/**
 * Printable content width of an A4 portrait page (210mm) with 18mm left and 18mm right margins:
 * (210 - 36) / 25.4 * 96 ≈ 657.6px.
 */
export const A4_CONTENT_WIDTH_PX = 657;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, "&quot;");

export interface TablePlan {
  mode: "normal" | "compact" | "split";
  chunks: number[][];
  /** Proportional percentage widths for each column inside each chunk. */
  chunkPercents: number[][];
}

/**
 * Estimates comfortable and compressed minimum column widths for a table, then chooses:
 *  - "normal": fits comfortably as-is on A4
 *  - "compact": Stage 1 — tighter padding & smaller font with proportional widths so all columns fit
 *  - "split": Stage 2 — splits wide tables into stacked column groups (repeating col 0 as anchor when reasonable)
 */
export function planTableForA4(
  headers: string[],
  rows: string[][],
  resizedWidths?: number[],
  maxWidthPx = A4_CONTENT_WIDTH_PX,
): TablePlan {
  const colCount = headers.length;
  if (colCount === 0) {
    return { mode: "normal", chunks: [], chunkPercents: [] };
  }

  const estWidths: number[] = [];
  const minWidths: number[] = [];

  for (let c = 0; c < colCount; c++) {
    const headerText = (headers[c] ?? "").trim();
    let maxChars = headerText.length;
    let longestWord = longestToken(headerText);

    for (const row of rows) {
      const cellText = (row[c] ?? "").trim();
      if (cellText.length > maxChars) maxChars = cellText.length;
      const word = longestToken(cellText);
      if (word > longestWord) longestWord = word;
    }

    const userW = resizedWidths && resizedWidths[c] > 0 ? resizedWidths[c] : 0;
    // Comfortable width at 10pt (~7.2px/char) + 16px horizontal padding
    const naturalEst = Math.max(60, Math.min(240, Math.round(maxChars * 7.2 + 18)));
    const est = userW > 0 ? Math.max(54, Math.min(320, Math.round(userW))) : naturalEst;

    // Compressed width at 8.5pt (~6px/char) + 10px horizontal padding, respecting word readability
    const wordFloor = Math.min(130, Math.round(Math.min(longestWord, 18) * 6.0 + 12));
    const minW = Math.max(52, Math.min(150, Math.max(wordFloor, Math.round(Math.min(maxChars, 22) * 5.6 + 12))));

    estWidths.push(est);
    minWidths.push(minW);
  }

  const totalEst = estWidths.reduce((a, b) => a + b, 0);
  const totalMin = minWidths.reduce((a, b) => a + b, 0);

  if (totalEst <= maxWidthPx && colCount <= 6) {
    const allCols = Array.from({ length: colCount }, (_, i) => i);
    return {
      mode: "normal",
      chunks: [allCols],
      chunkPercents: [toPercents(allCols.map((i) => estWidths[i]))],
    };
  }

  if (totalMin <= maxWidthPx) {
    const allCols = Array.from({ length: colCount }, (_, i) => i);
    // Blend minW and estW proportionally so every column gets at least minW and extra space follows estW
    const slack = maxWidthPx - totalMin;
    const extraWeights = allCols.map((i) => Math.max(0, estWidths[i] - minWidths[i]));
    const extraTotal = extraWeights.reduce((a, b) => a + b, 0);
    const alloc = allCols.map((i, idx) =>
      minWidths[i] + (extraTotal > 0 ? (slack * extraWeights[idx]) / extraTotal : slack / colCount),
    );
    return {
      mode: "compact",
      chunks: [allCols],
      chunkPercents: [toPercents(alloc)],
    };
  }

  // Stage 2: Split horizontally into stacked column chunks so zero columns clip or become unreadable
  const repeatFirst = colCount > 2 && minWidths[0] <= Math.round(maxWidthPx * 0.28);
  const chunks: number[][] = [];
  let cursor = repeatFirst ? 1 : 0;

  while (cursor < colCount) {
    const chunk: number[] = repeatFirst ? [0] : [];
    let used = repeatFirst ? minWidths[0] : 0;

    while (cursor < colCount) {
      const nextW = minWidths[cursor];
      const hasDataCol = repeatFirst ? chunk.length > 1 : chunk.length > 0;
      if (hasDataCol && used + nextW > maxWidthPx) break;
      chunk.push(cursor);
      used += nextW;
      cursor++;
    }
    chunks.push(chunk);
  }

  const chunkPercents = chunks.map((chunk) =>
    toPercents(chunk.map((i) => Math.max(minWidths[i], Math.min(estWidths[i], 220)))),
  );

  return { mode: "split", chunks, chunkPercents };
}

function longestToken(text: string): number {
  let max = 0;
  for (const part of text.split(/\s+/)) {
    if (part.length > max) max = part.length;
  }
  return max;
}

function toPercents(weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => Number(((w / sum) * 100).toFixed(2)));
}

function formatColumnRange(cols: number[], totalCols: number): string {
  // Format 1-based column indices cleanly, e.g. "Columns 1–5 of 10" or "Columns 1, 6–10 of 10"
  const ranges: string[] = [];
  let start = cols[0];
  let prev = cols[0];
  for (let i = 1; i < cols.length; i++) {
    if (cols[i] === prev + 1) {
      prev = cols[i];
    } else {
      ranges.push(start === prev ? `${start + 1}` : `${start + 1}–${prev + 1}`);
      start = cols[i];
      prev = cols[i];
    }
  }
  ranges.push(start === prev ? `${start + 1}` : `${start + 1}–${prev + 1}`);
  return `Columns ${ranges.join(", ")} of ${totalCols}`;
}

function stripMarkdownImageTarget(target: string): string {
  let t = target.trim();
  if (t.startsWith("<")) {
    const end = t.indexOf(">");
    if (end > 1) return t.slice(1, end).trim();
  }
  // Strip optional trailing markdown title (`"caption"` or `'caption'`)
  t = t.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim();
  return t.replace(/^<|>$/g, "").trim();
}

function extractRawImagePath(img: HTMLImageElement): string {
  const dataMd = img.getAttribute("data-md") || "";
  const match = dataMd.match(/^!\[[^\]]*\]\((.*)\)$/);
  if (match) {
    const cleaned = stripMarkdownImageTarget(match[1]);
    if (cleaned) return cleaned;
  }
  return (img.getAttribute("src") || "").trim();
}

function isTauriAssetUrl(src: string): boolean {
  return /^(?:asset:\/\/localhost\/|https?:\/\/asset\.localhost\/)/i.test(src);
}

function isDataUri(src: string): boolean {
  return /^data:/i.test(src);
}

function isBlobUri(src: string): boolean {
  return /^blob:/i.test(src);
}

function isHttpRemoteUrl(src: string): boolean {
  return /^https?:\/\//i.test(src) && !isTauriAssetUrl(src);
}

function resolvePdfImageTarget(rawInput: string): { attr: "src" | "data-pdf-local"; value: string; needsFetch: boolean } {
  const raw = stripMarkdownImageTarget(rawInput);
  if (!raw) return { attr: "src", value: "", needsFetch: false };
  if (isDataUri(raw)) return { attr: "src", value: raw, needsFetch: false };
  if (isBlobUri(raw) || isHttpRemoteUrl(raw)) return { attr: "src", value: raw, needsFetch: true };
  const cached = getCachedImageSrc(raw);
  if (cached && isDataUri(cached)) return { attr: "src", value: cached, needsFetch: false };
  return { attr: "data-pdf-local", value: raw, needsFetch: false };
}

function applyResolvedImageAttrs(img: HTMLImageElement, resolved: ReturnType<typeof resolvePdfImageTarget>): void {
  if (!resolved.value) return;
  if (resolved.attr === "src") {
    img.setAttribute("src", resolved.value);
    if (resolved.needsFetch) img.setAttribute("data-pdf-fetch", "1");
  } else {
    img.removeAttribute("src");
    img.setAttribute("data-pdf-local", resolved.value);
  }
}

function rewriteImageForPdf(img: HTMLImageElement): void {
  const raw = extractRawImagePath(img);
  img.removeAttribute("contenteditable");
  img.removeAttribute("draggable");
  img.removeAttribute("data-md");
  img.removeAttribute("data-ref");
  applyResolvedImageAttrs(img, resolvePdfImageTarget(raw));
}

/**
 * If `markdownToHtml` left an image as raw `![alt](path)` or `![alt][ref]` text (e.g. for an
 * external file, relative attachment without base dir, or `file://` URI), convert it into an
 * `<img>` so runtime fetching or Rust disk inlining can embed it in the PDF.
 */
function hydrateUnresolvedMarkdownImages(container: HTMLElement, md: string): void {
  const refMap = new Map<string, string>();
  for (const line of md.split("\n")) {
    const rm = line.match(/^\s*\[([a-zA-Z0-9_\-]+)\]:\s*(\S+)\s*$/);
    if (rm) refMap.set(rm[1].toLowerCase(), rm[2]);
  }

  const IMAGE_RE = /!\[([^\]\n]*)\](?:\(((?:[^()\n]|\([^()\n]*\))+)\)|\[([^\]\n]+)\])/g;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    const parent = current.parentElement;
    if (parent && !parent.closest("pre, code") && (current.nodeValue || "").includes("![")) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }
  for (const node of textNodes) {
    const text = node.nodeValue || "";
    IMAGE_RE.lastIndex = 0;
    if (!IMAGE_RE.test(text)) continue;
    IMAGE_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = IMAGE_RE.exec(text)) !== null) {
      const targetRaw = m[2] !== undefined ? stripMarkdownImageTarget(m[2]) : refMap.get((m[3] || "").trim().toLowerCase());
      if (!targetRaw) continue;
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const img = document.createElement("img");
      img.className = "md-img";
      img.alt = m[1] || "Image";
      applyResolvedImageAttrs(img, resolvePdfImageTarget(targetRaw));
      frag.appendChild(img);
      last = m.index + m[0].length;
    }
    if (last === 0) continue;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}

async function normalizeImageBlobMime(blob: Blob): Promise<Blob> {
  if (blob.type && blob.type.startsWith("image/")) return blob;
  try {
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return new Blob([blob], { type: "image/png" });
    }
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return new Blob([blob], { type: "image/jpeg" });
    }
    if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) {
      return new Blob([blob], { type: "image/gif" });
    }
    if (head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
      return new Blob([blob], { type: "image/webp" });
    }
  } catch {
    /* ignore */
  }
  return new Blob([blob], { type: "image/png" });
}

async function fetchToDataUrl(url: string, timeoutMs = 4000): Promise<string | null> {
  if (typeof fetch !== "function") return null;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!resp.ok) return null;
    const rawBlob = await resp.blob();
    if (!rawBlob || rawBlob.size === 0) return null;
    const blob = await normalizeImageBlobMime(rawBlob);
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === "string" && reader.result.startsWith("data:") ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function captureLiveDomImage(targetSrc: string, liveRoot?: HTMLElement | null): string | null {
  if (typeof document === "undefined") return null;
  const roots: ParentNode[] = [];
  if (liveRoot) roots.push(liveRoot);
  if (!liveRoot || liveRoot !== document.body) roots.push(document);
  for (const root of roots) {
    const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
    for (const el of imgs) {
      if (!el.complete || el.naturalWidth === 0) continue;
      const elSrc = el.getAttribute("src") || "";
      const dataMd = el.getAttribute("data-md") || "";
      if (el.src === targetSrc || elSrc === targetSrc || (dataMd && dataMd.includes(targetSrc))) {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = el.naturalWidth;
          canvas.height = el.naturalHeight;
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          ctx.drawImage(el, 0, 0);
          return canvas.toDataURL("image/png");
        } catch {
          /* tainted canvas or unsupported in test DOM */
        }
      }
    }
  }
  return null;
}

/**
 * Converts `blob:` and remote HTTP(S) images into self-contained `data:` URIs inside the main
 * WebView context, because off-screen print WebViews load HTML at `about:blank` and cannot access
 * `blob:tauri://...` URLs across origins.
 */
async function inlineRuntimeImages(root: HTMLElement, liveRoot?: HTMLElement | null): Promise<void> {
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-pdf-fetch="1"]'));
  await Promise.all(
    imgs.map(async (img) => {
      img.removeAttribute("data-pdf-fetch");
      const src = img.getAttribute("src") || "";
      if (!src) return;
      const fetched = await fetchToDataUrl(src);
      if (fetched) {
        img.setAttribute("src", fetched);
        return;
      }
      const captured = captureLiveDomImage(src, liveRoot);
      if (captured) {
        img.setAttribute("src", captured);
      }
    }),
  );
}

function transformTablesForPdf(container: HTMLElement): void {
  const wraps = Array.from(container.querySelectorAll<HTMLElement>(".md-tablewrap"));
  for (const wrap of wraps) {
    const tbl = wrap.querySelector<HTMLTableElement>("table");
    if (!tbl) continue;

    const headCells = Array.from(tbl.querySelectorAll<HTMLTableCellElement>("thead tr th"));
    const bodyRows = Array.from(tbl.querySelectorAll<HTMLTableRowElement>("tbody tr"));
    if (headCells.length === 0) continue;

    const headersText = headCells.map((th) => th.textContent || "");
    const headersHtml = headCells.map((th) => th.innerHTML);
    const aligns = (tbl.getAttribute("data-align") || "").split(",");
    const resizedWidths = (tbl.getAttribute("data-widths") || "")
      .split(",")
      .map((s) => Number(s.trim()) || 0)
      .filter((n) => n > 0);

    const rowsText = bodyRows.map((tr) =>
      Array.from(tr.children).map((td) => td.textContent || ""),
    );
    const rowsHtml = bodyRows.map((tr) =>
      Array.from(tr.children).map((td) => td.innerHTML),
    );

    const plan = planTableForA4(
      headersText,
      rowsText,
      resizedWidths.length === headCells.length ? resizedWidths : undefined,
    );

    const outWrap = document.createElement("div");
    outWrap.className = "pdf-table-block";

    const alignCss = (colIdx: number) => {
      const a = aligns[colIdx] || "n";
      return a === "r" ? "text-align:right" : a === "c" ? "text-align:center" : "text-align:left";
    };

    plan.chunks.forEach((cols, chunkIdx) => {
      if (plan.mode === "split") {
        const label = document.createElement("div");
        label.className = "pdf-tbl-part-label";
        label.textContent = `Table part ${chunkIdx + 1} of ${plan.chunks.length} · ${formatColumnRange(cols, headCells.length)}`;
        outWrap.appendChild(label);
      }

      const nextTbl = document.createElement("table");
      nextTbl.className = plan.mode === "normal" ? "pdf-tbl" : "pdf-tbl pdf-tbl-compact";
      nextTbl.setAttribute("data-fit", plan.mode);

      const percents = plan.chunkPercents[chunkIdx];
      if (percents && percents.length === cols.length) {
        const colgroup = document.createElement("colgroup");
        percents.forEach((pct) => {
          const col = document.createElement("col");
          col.style.width = `${pct}%`;
          colgroup.appendChild(col);
        });
        nextTbl.appendChild(colgroup);
      }

      const thead = document.createElement("thead");
      const htr = document.createElement("tr");
      cols.forEach((c) => {
        const th = document.createElement("th");
        th.setAttribute("style", alignCss(c));
        th.innerHTML = headersHtml[c] ?? "";
        htr.appendChild(th);
      });
      thead.appendChild(htr);
      nextTbl.appendChild(thead);

      const tbody = document.createElement("tbody");
      rowsHtml.forEach((row) => {
        const tr = document.createElement("tr");
        cols.forEach((c) => {
          const td = document.createElement("td");
          td.setAttribute("style", alignCss(c));
          td.innerHTML = row[c] ?? "";
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      nextTbl.appendChild(tbody);

      outWrap.appendChild(nextTbl);
    });

    wrap.replaceWith(outWrap);
  }
}

function galleryHtml(note: NoteItem): string {
  const urls: string[] = [];
  if (Array.isArray(note.media_urls)) {
    for (const u of note.media_urls) {
      if (u && !urls.includes(u)) urls.push(u);
    }
  }
  if (note.media_url && !urls.includes(note.media_url)) {
    urls.push(note.media_url);
  }
  if (urls.length === 0) return "";
  const imgs = urls
    .map((u) => {
      const resolved = resolvePdfImageTarget(u);
      const attrs =
        resolved.attr === "src"
          ? `src="${escapeAttr(resolved.value)}"${resolved.needsFetch ? ' data-pdf-fetch="1"' : ""}`
          : `data-pdf-local="${escapeAttr(resolved.value)}"`;
      return `<div class="pdf-gallery-item"><img class="md-img" ${attrs} alt="Attachment"></div>`;
    })
    .join("");
  return `<div class="pdf-gallery">${imgs}</div>`;
}

function buildPdfDocumentParts(note: NoteItem): { title: string; titleBlock: string; bodyWrapper: HTMLElement } {
  const rawTitle = cleanText(note.title || "").trim();
  const md = contentToMarkdown(note.content ?? []);
  const bodyHtmlRaw = markdownToHtml(md);

  const container = document.createElement("div");
  container.className = "pdf-body";
  container.innerHTML = bodyHtmlRaw;

  // Strip editor-only attributes and spacer gaps
  container.querySelectorAll("[contenteditable]").forEach((el) => el.removeAttribute("contenteditable"));
  container.querySelectorAll("[spellcheck]").forEach((el) => el.removeAttribute("spellcheck"));
  container.querySelectorAll("[data-gap]").forEach((el) => {
    if (!(el.textContent || "").trim() && !el.querySelector("img")) el.remove();
  });

  // Rewrite images so local files are inlined by Rust and blob/remote URLs are fetched before export
  container.querySelectorAll<HTMLImageElement>("img").forEach(rewriteImageForPdf);
  hydrateUnresolvedMarkdownImages(container, md);

  // Fit wide tables (Stage 1: compress, Stage 2: split columns vertically)
  transformTablesForPdf(container);

  // Format checkbox glyphs cleanly for print (.md-cb is the class emitted by markdownToHtml)
  container.querySelectorAll<HTMLElement>(".md-task, .md-task-done").forEach((task) => {
    const done = task.classList.contains("md-task-done");
    const box = task.querySelector<HTMLElement>(".md-cb");
    if (box) {
      box.textContent = done ? "✓" : "";
      box.setAttribute("data-checked", done ? "true" : "false");
    }
  });

  const bodyWrapper = document.createElement("div");
  const galleryMarkup = galleryHtml(note);
  if (galleryMarkup) {
    const tmp = document.createElement("div");
    tmp.innerHTML = galleryMarkup;
    while (tmp.firstChild) bodyWrapper.appendChild(tmp.firstChild);
  }
  bodyWrapper.appendChild(container);

  const titleBlock = rawTitle ? `<h1 class="pdf-title">${escapeHtml(rawTitle)}</h1>` : "";
  return { title: rawTitle || "Untitled", titleBlock, bodyWrapper };
}

function renderPdfDocumentHtml(title: string, titleBlock: string, contentHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 0;
  }

  *, *::before, *::after {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }

  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    background: #ffffff !important;
    color: #18181b !important;
    font-family: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Liberation Sans", Arial, sans-serif;
    font-size: 10.5pt;
    line-height: 1.6;
    overflow-wrap: break-word;
    word-wrap: break-word;
  }

  .pdf-doc {
    width: 100%;
    max-width: 100%;
    background: #ffffff;
    color: #18181b;
  }

  .pdf-title {
    margin: 0 0 14pt 0;
    padding: 0 0 8pt 0;
    font-size: 20pt;
    font-weight: 700;
    line-height: 1.25;
    letter-spacing: -0.02em;
    color: #09090b;
    border-bottom: 1.5pt solid #e4e4e7;
    break-after: avoid;
    page-break-after: avoid;
  }

  .pdf-body > div {
    margin: 0 0 4pt 0;
    min-height: 1.2em;
  }

  /* Headings */
  .md-h1 {
    font-size: 16pt;
    font-weight: 700;
    line-height: 1.3;
    color: #09090b;
    margin: 15pt 0 6pt 0 !important;
    letter-spacing: -0.015em;
    break-after: avoid;
    page-break-after: avoid;
  }

  .md-h2 {
    font-size: 13.5pt;
    font-weight: 700;
    line-height: 1.35;
    color: #09090b;
    margin: 12pt 0 5pt 0 !important;
    break-after: avoid;
    page-break-after: avoid;
  }

  .md-h3 {
    font-size: 11.5pt;
    font-weight: 600;
    line-height: 1.4;
    color: #18181b;
    margin: 10pt 0 4pt 0 !important;
    break-after: avoid;
    page-break-after: avoid;
  }

  /* Bullet & numbered lists */
  .md-li, .md-ol, .md-task, .md-task-done {
    position: relative;
    padding-left: calc(18px + var(--md-depth, 0) * 18px);
    margin: 2.5pt 0 !important;
  }

  .md-li::before {
    content: "•";
    position: absolute;
    left: calc(4px + var(--md-depth, 0) * 18px);
    top: 0;
    color: #52525b;
    font-weight: 700;
  }

  .md-ol::before {
    content: attr(data-p);
    position: absolute;
    left: calc(0px + var(--md-depth, 0) * 18px);
    top: 0;
    color: #52525b;
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }

  /* Task checklists */
  .md-cb {
    position: absolute;
    left: calc(1px + var(--md-depth, 0) * 18px);
    top: 3px;
    width: 12px;
    height: 12px;
    border: 1.25px solid #52525b;
    border-radius: 2.5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 9px;
    font-weight: 700;
    line-height: 1;
    color: #ffffff;
    background: #ffffff;
  }

  .md-task-done .md-cb {
    background: #18181b;
    border-color: #18181b;
    color: #ffffff;
  }

  .md-task-done {
    color: #71717a;
    text-decoration: line-through;
  }

  /* Inline marks */
  strong, b { font-weight: 700; color: #09090b; }
  em, i { font-style: italic; }
  del, s { text-decoration: line-through; color: #71717a; }

  mark.md-mark, mark {
    background: #fef08a !important;
    color: #18181b !important;
    padding: 0.06em 0.28em;
    border-radius: 3px;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }

  code.md-code {
    font-family: "JetBrains Mono", "Cascadia Mono", "Consolas", "Liberation Mono", ui-monospace, monospace;
    font-size: 9pt;
    background: #f4f4f5 !important;
    color: #18181b;
    border: 0.75px solid #e4e4e7;
    border-radius: 3px;
    padding: 0.08em 0.3em;
    overflow-wrap: anywhere;
  }

  a.md-link, a {
    color: #1d4ed8;
    text-decoration: underline;
    text-underline-offset: 2px;
    overflow-wrap: anywhere;
  }

  .md-tag {
    display: inline-block;
    font-size: 8.8pt;
    font-weight: 500;
    color: #27272a;
    background: #f4f4f5;
    border: 0.75px solid #d4d4d8;
    border-radius: 999px;
    padding: 0 5px;
    line-height: 1.4;
  }

  .md-due {
    display: inline-block;
    font-size: 8.8pt;
    font-weight: 600;
    color: #1e40af;
    background: #eff6ff;
    border: 0.75px solid #bfdbfe;
    border-radius: 4px;
    padding: 0 5px;
    line-height: 1.4;
  }

  .md-due[data-due-state="overdue"] {
    color: #b91c1c;
    background: #fef2f2;
    border-color: #fecaca;
  }

  .md-due[data-due-state="today"] {
    color: #b45309;
    background: #fffbeb;
    border-color: #fde68a;
  }

  .md-prio {
    display: inline-block;
    font-size: 8.8pt;
    font-weight: 600;
    border: 0.75px solid #d4d4d8;
    border-radius: 4px;
    padding: 0 5px;
    line-height: 1.4;
  }

  .md-prio[data-prio="high"] {
    color: #ffffff;
    background: #1e40af;
    border-color: #1e40af;
  }

  .md-prio[data-prio="low"] {
    color: #71717a;
    background: transparent;
    border-style: dashed;
    border-color: #d4d4d8;
  }

  .md-task-done .md-prio[data-prio] {
    color: inherit;
    background: transparent;
    border-style: solid;
    border-color: #d4d4d8;
  }

  sub { font-size: 0.75em; vertical-align: sub; }
  sup { font-size: 0.75em; vertical-align: super; }

  .md-footnote-ref {
    font-size: 0.75em;
    vertical-align: super;
    color: #1d4ed8;
    font-weight: 600;
  }

  .md-footnote-def {
    font-size: 9pt;
    color: #52525b;
    padding-left: 24px;
    position: relative;
    margin-top: 4pt !important;
  }

  .md-fn-badge {
    font-family: ui-monospace, monospace;
    font-size: 8.5pt;
    color: #3f3f46;
    margin-right: 6px;
    font-weight: 600;
  }

  /* Blockquotes & definitions */
  .md-quote {
    border-left: 3px solid #a1a1aa;
    background: #fafafa !important;
    padding: 3pt 8pt 3pt 11pt;
    margin: 6pt 0 !important;
    color: #3f3f46;
  }

  .md-def {
    padding-left: 16px;
    border-left: 2px solid #e4e4e7;
    color: #3f3f46;
    margin: 2pt 0 4pt 4px !important;
  }

  /* Code blocks */
  pre.md-pre {
    position: relative;
    margin: 8pt 0 !important;
    padding: 9pt 11pt;
    background: #f8fafc !important;
    border: 1px solid #e2e8f0;
    border-radius: 5px;
    font-family: "JetBrains Mono", "Cascadia Mono", "Consolas", "Liberation Mono", ui-monospace, monospace;
    font-size: 8.8pt;
    line-height: 1.5;
    color: #0f172a;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
    overflow: hidden;
    break-inside: avoid;
    page-break-inside: avoid;
  }

  pre.md-pre[data-lang]:not([data-lang=""])::before {
    content: attr(data-lang);
    display: block;
    font-size: 7.5pt;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #64748b;
    margin-bottom: 5pt;
    padding-bottom: 3pt;
    border-bottom: 0.75px solid #e2e8f0;
  }

  /* Horizontal rules */
  .md-hr {
    margin: 10pt 0 !important;
  }

  .md-hr hr {
    border: none;
    border-top: 1px solid #d4d4d8;
    margin: 0;
  }

  /* Images */
  .md-img {
    display: block;
    max-width: 100%;
    max-height: 225mm;
    width: auto;
    height: auto;
    object-fit: contain;
    margin: 8pt 0;
    border-radius: 4px;
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .pdf-gallery {
    margin: 6pt 0 10pt 0;
  }

  /* Tables (normal, Stage 1 compressed, Stage 2 split chunks) */
  .pdf-table-block {
    margin: 10pt 0;
    width: 100%;
    max-width: 100%;
  }

  .pdf-tbl-part-label {
    font-size: 8pt;
    font-weight: 600;
    color: #52525b;
    margin: 8pt 0 3pt 0;
    letter-spacing: 0.02em;
    break-after: avoid;
    page-break-after: avoid;
  }

  .pdf-tbl-part-label:first-child {
    margin-top: 0;
  }

  table.pdf-tbl {
    width: 100%;
    max-width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 9.5pt;
    line-height: 1.4;
    margin: 0;
  }

  table.pdf-tbl thead {
    display: table-header-group;
  }

  table.pdf-tbl tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  table.pdf-tbl th,
  table.pdf-tbl td {
    border: 0.75px solid #d4d4d8;
    padding: 5pt 6.5pt;
    vertical-align: top;
    overflow-wrap: break-word;
    word-break: break-word;
    hyphens: auto;
  }

  table.pdf-tbl th {
    background: #f4f4f5 !important;
    color: #09090b;
    font-weight: 600;
  }

  table.pdf-tbl tbody tr:nth-child(even) td {
    background: #fafafa !important;
  }

  table.pdf-tbl.pdf-tbl-compact {
    font-size: 8.3pt;
    line-height: 1.35;
  }

  table.pdf-tbl.pdf-tbl-compact th,
  table.pdf-tbl.pdf-tbl-compact td {
    padding: 3.5pt 4.5pt;
  }
</style>
</head>
<body>
  <article class="pdf-doc">
    ${titleBlock}
    ${contentHtml}
  </article>
</body>
</html>`;
}

/**
 * Builds a complete, theme-independent white A4 HTML document from a note's title and Markdown
 * content. Original note data is never modified.
 */
export function buildNotePdfHtml(note: NoteItem): string {
  const { title, titleBlock, bodyWrapper } = buildPdfDocumentParts(note);
  return renderPdfDocumentHtml(title, titleBlock, bodyWrapper.innerHTML);
}

/**
 * Builds the standalone white A4 PDF HTML and resolves any runtime `blob:` / remote images in the
 * live WebView context so off-screen printing renders every image cleanly.
 */
export async function prepareNotePdfHtml(
  note: NoteItem,
  liveRoot?: HTMLElement | null,
): Promise<string> {
  const { title, titleBlock, bodyWrapper } = buildPdfDocumentParts(note);
  await inlineRuntimeImages(bodyWrapper, liveRoot);
  return renderPdfDocumentHtml(title, titleBlock, bodyWrapper.innerHTML);
}

/**
 * Exports a note directly to a user-chosen A4 PDF file without touching the original Markdown file.
 * Returns the saved file path, or `null` if the user cancelled the Save dialog.
 */
export async function exportNoteAsPdf(
  note: NoteItem,
  liveRoot?: HTMLElement | null,
): Promise<string | null> {
  const html = await prepareNotePdfHtml(note, liveRoot);
  const title = cleanText(note.title || "").trim() || "Untitled";
  return await tauriApi.exportNotePdf(html, title, note.source_path);
}
