// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { WritingLint } from "../api/tauriBridge";
import {
  applyLintReplacement,
  extractEditableBlocks,
  parseVocabularyInput,
  resolveLintRange,
  writingConfigFromSettings,
} from "./writingCheck";

describe("writingCheck helpers", () => {
  it("defaults writing checks to disabled when settings fields are absent", () => {
    expect(writingConfigFromSettings({})).toEqual({
      enabled: false,
      spelling: true,
      grammar: true,
      dialect: "american",
    });

    expect(
      writingConfigFromSettings({
        writing_checks_enabled: true,
        writing_check_spelling: false,
        writing_check_grammar: true,
        writing_dialect: "british",
      }),
    ).toEqual({
      enabled: true,
      spelling: false,
      grammar: true,
      dialect: "british",
    });
  });

  it("splits, trims, collapses whitespace, and deduplicates vocabulary input case-insensitively", () => {
    expect(parseVocabularyInput(" DoIT , doit,\n  Next.js \n\n custom   term , , CUSTOM term ")).toEqual([
      "DoIT",
      "Next.js",
      "custom term",
    ]);
  });

  it("extracts editable blocks while skipping code/figures/hr and marking inline tokens ignored", () => {
    const body = document.createElement("div");
    body.innerHTML = [
      `<div>Hello <code class="md-code">foobar</code> <span class="md-tag">#work</span> <span class="md-due">@2026-12-08</span> <span class="md-prio">!high</span> visit https://example.com/typoo today.</div>`,
      `<pre class="md-pre" contenteditable="plaintext-only"><code>badspeling</code></pre>`,
      `<div class="md-figure" data-figure="chart" contenteditable="false"></div>`,
      `<div class="md-hr" contenteditable="false"><hr></div>`,
      `<div class="md-tablewrap" contenteditable="false"><table><thead><tr><th>Header wrd</th></tr></thead><tbody><tr><td>Cell wrd</td></tr></tbody></table></div>`,
    ].join("");

    const blocks = extractEditableBlocks(body);
    expect(blocks.length).toBe(3);

    expect(blocks[0].text).toBe("Hello foobar #work @2026-12-08 !high visit https://example.com/typoo today.");
    const ignoredSlices = blocks[0].ignoredRanges.map(([s, e]) => blocks[0].text.slice(s, e));
    expect(ignoredSlices).toEqual(
      expect.arrayContaining(["foobar", "#work", "@2026-12-08", "!high", "https://example.com/typoo"]),
    );

    expect(blocks[1].text).toBe("Header wrd");
    expect(blocks[2].text).toBe("Cell wrd");
  });

  it("resolves UTF-16 ranges accurately across split elements and emojis and rejects stale text", () => {
    const body = document.createElement("div");
    body.innerHTML = `<div>🔥 <strong>re</strong>cieve soon</div>`;
    const blocks = extractEditableBlocks(body);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe("🔥 recieve soon");

    const lint: WritingLint = {
      block_id: 0,
      start: 3,
      end: 10,
      kind: "spelling",
      text: "recieve",
      message: "Did you mean receive?",
      suggestions: [{ label: "receive", replacement: "receive" }],
    };

    const range = resolveLintRange(blocks[0], lint);
    expect(range).not.toBeNull();
    expect(range!.toString()).toBe("recieve");

    // Mutate DOM text so lint text becomes stale -> resolveLintRange rejects it.
    (blocks[0].runs[1].node as Text).data = "receive soon";
    expect(resolveLintRange(blocks[0], lint)).toBeNull();
  });

  it("applies lint replacements in single text nodes and across formatted boundaries", () => {
    const singleBody = document.createElement("div");
    singleBody.innerHTML = `<div>I will <strong>recieve</strong> it</div>`;
    const singleBlocks = extractEditableBlocks(singleBody);
    const singleRange = resolveLintRange(singleBlocks[0], {
      block_id: 0,
      start: 7,
      end: 14,
      kind: "spelling",
      text: "recieve",
      message: "spelling",
      suggestions: [],
    });
    expect(singleRange).not.toBeNull();
    expect(applyLintReplacement(singleRange!, "receive", singleBody)).toBe(true);
    expect(singleBody.innerHTML).toBe(`<div>I will <strong>receive</strong> it</div>`);

    const splitBody = document.createElement("div");
    splitBody.innerHTML = `<div><strong>re</strong>cieve it</div>`;
    const splitBlocks = extractEditableBlocks(splitBody);
    const splitRange = resolveLintRange(splitBlocks[0], {
      block_id: 0,
      start: 0,
      end: 7,
      kind: "spelling",
      text: "recieve",
      message: "spelling",
      suggestions: [],
    });
    expect(splitRange).not.toBeNull();
    expect(applyLintReplacement(splitRange!, "receive", splitBody)).toBe(true);
    expect(splitBody.textContent).toBe("receive it");
  });

  it("splits <br> line breaks inside a block into separate checkable blocks", () => {
    const body = document.createElement("div");
    body.innerHTML = `<div class="md-ol" data-p="1. ">first line<br>second line</div>`;
    const blocks = extractEditableBlocks(body);
    expect(blocks.map((b) => b.text)).toEqual(["first line", "second line"]);
    expect(blocks[0].runs[0].node.data).toBe("first line");
    expect(blocks[1].runs[0].node.data).toBe("second line");
  });
});
