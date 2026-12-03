// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import { buildNotePdfHtml, planTableForA4, prepareNotePdfHtml } from "./pdfExport";

function makeNote(lines: string[], overrides: Partial<NoteItem> = {}): NoteItem {
  return {
    id: "note-1",
    title: "Quarterly Plan",
    category: "SecretShelfName",
    last_edited: 1700000000000,
    grid_coordinates: { x: 0, y: 0, w: 300, h: 300 },
    content: lines.map((text, i) => ({
      id: `line-${i}`,
      text,
      is_todo: false,
      completed: false,
    })),
    ...overrides,
  };
}

describe("planTableForA4", () => {
  it("keeps narrow tables in normal mode", () => {
    const plan = planTableForA4(
      ["Name", "Role", "Status"],
      [
        ["Alice", "Engineer", "Done"],
        ["Bob", "Designer", "Active"],
      ],
    );
    expect(plan.mode).toBe("normal");
    expect(plan.chunks).toEqual([[0, 1, 2]]);
  });

  it("compresses moderately wide tables in Stage 1 without splitting", () => {
    const plan = planTableForA4(
      ["Item", "Owner", "Q1", "Q2", "Q3", "Q4", "Notes"],
      [["Launch", "Yasir", "100", "200", "300", "400", "On track"]],
    );
    expect(plan.mode).toBe("compact");
    expect(plan.chunks).toEqual([[0, 1, 2, 3, 4, 5, 6]]);
    const sum = plan.chunkPercents[0].reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(99);
    expect(sum).toBeLessThan(101);
  });

  it("splits very wide tables in Stage 2 into stacked column groups repeating col 0", () => {
    const headers = [
      "Project",
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const rows = [
      [
        "Alpha",
        "12000",
        "13000",
        "14000",
        "15000",
        "16000",
        "17000",
        "18000",
        "19000",
        "20000",
        "21000",
        "22000",
        "23000",
      ],
    ];
    const plan = planTableForA4(headers, rows);
    expect(plan.mode).toBe("split");
    expect(plan.chunks.length).toBeGreaterThan(1);
    // Every chunk starts with column 0 (Project) so stacked rows stay readable
    for (const chunk of plan.chunks) {
      expect(chunk[0]).toBe(0);
    }
    // Every column 0..12 appears across the chunks (zero data loss)
    const covered = new Set(plan.chunks.flat());
    expect(covered.size).toBe(headers.length);
  });
});

describe("buildNotePdfHtml", () => {
  it("renders title and markdown on white A4 paper without shelf or date metadata", () => {
    const note = makeNote([
      "# Heading One",
      "## Heading Two",
      "### Heading Three",
      "- Bullet item",
      "1. Numbered item",
      "Some ==highlighted== and **bold** text",
      "```ts",
      "const x = 42;",
      "```",
    ]);
    note.content.push({ id: "t1", text: "Ship PDF export", is_todo: true, completed: true });
    note.content.push({ id: "t2", text: "Celebrate", is_todo: true, completed: false });

    const html = buildNotePdfHtml(note);

    expect(html).toContain("size: A4 portrait");
    expect(html).toContain("background: #ffffff !important");
    expect(html).toContain("print-color-adjust: exact !important");
    expect(html).toContain('<h1 class="pdf-title">Quarterly Plan</h1>');
    // Must not include shelf name
    expect(html).not.toContain("SecretShelfName");
    // Headings, lists, highlights, code, tasks
    expect(html).toContain("md-h1");
    expect(html).toContain("md-h2");
    expect(html).toContain("md-h3");
    expect(html).toContain("md-li");
    expect(html).toContain("md-ol");
    expect(html).toContain("<mark class=\"md-mark\">highlighted</mark>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("md-pre");
    expect(html).toContain("md-task-done");
    expect(html).toContain("md-task");
    // Editor-only attributes stripped
    expect(html).not.toContain("contenteditable");
  });

  it("rewrites local attachment images to data-pdf-local and preserves data URIs", () => {
    const note = makeNote([
      "![Local](assets/abc123.png)",
      "![Inline](data:image/png;base64,AAAA)",
    ]);
    const html = buildNotePdfHtml(note);
    expect(html).toContain('data-pdf-local="assets/abc123.png"');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
  });

  it("populates checked glyphs on completed task checkboxes (.md-cb)", () => {
    const note = makeNote([]);
    note.content.push({ id: "t1", text: "Completed task", is_todo: true, completed: true });
    note.content.push({ id: "t2", text: "Open task", is_todo: true, completed: false });

    const html = buildNotePdfHtml(note);
    expect(html).toContain('<span class="md-cb" data-checked="true">✓</span>');
    expect(html).toContain('<span class="md-cb" data-checked="false"></span>');
  });

  it("rewrites asset protocol URLs, titles, and paths with parentheses to data-pdf-local", () => {
    const note = makeNote([
      "![Asset1](asset://localhost/%2Fhome%2Fuser%2Fshot.png)",
      "![Asset2](http://asset.localhost/C%3A/notes/pic.png)",
      '![Titled](assets/photo.png "caption")',
      "![Parens](assets/shot (1).png)",
    ]);
    const html = buildNotePdfHtml(note);
    expect(html).toContain('data-pdf-local="asset://localhost/%2Fhome%2Fuser%2Fshot.png"');
    expect(html).toContain('data-pdf-local="http://asset.localhost/C%3A/notes/pic.png"');
    expect(html).toContain('data-pdf-local="assets/photo.png"');
    expect(html).toContain('data-pdf-local="assets/shot (1).png"');
    expect(html).not.toContain('src="http://asset.localhost');
  });

  it("inlines blob: images via fetch into base64 data URIs in prepareNotePdfHtml", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob([pngBytes], { type: "image/png" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const note = makeNote(["![Image](blob:tauri://localhost/7dc285ff-bd4a-4048-82bc-261234567890)"]);
      const html = await prepareNotePdfHtml(note);
      expect(mockFetch).toHaveBeenCalledWith(
        "blob:tauri://localhost/7dc285ff-bd4a-4048-82bc-261234567890",
        expect.anything(),
      );
      expect(html).toMatch(/src="data:image\/png;base64,iVBORw0KGgo="/);
      expect(html).not.toContain("blob:tauri://");
      expect(html).not.toContain("data-pdf-fetch");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders split table parts with continuation labels for very wide markdown tables", () => {
    const header = "| " + Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`).join(" | ") + " |";
    const sep = "| " + Array.from({ length: 12 }, () => "---").join(" | ") + " |";
    const row = "| " + Array.from({ length: 12 }, (_, i) => `Value_${i + 1}_longtext`).join(" | ") + " |";
    const note = makeNote([header, sep, row]);

    const html = buildNotePdfHtml(note);
    expect(html).toContain('data-fit="split"');
    expect(html).toContain("Table part 1 of");
    expect(html).toContain("Table part 2 of");
    expect(html).toContain("Value_12_longtext");
  });
});
