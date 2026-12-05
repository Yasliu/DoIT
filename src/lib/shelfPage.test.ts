import { describe, expect, it } from "vitest";
import { pageOf } from "./shelfPage";

const items = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}` }));

describe("pageOf", () => {
  it("shows one page of a big shelf, and keeps a note that just landed past it", () => {
    expect(pageOf(items, 24).map((n) => n.id)).toEqual(items.slice(0, 24).map((n) => n.id));
    expect(pageOf(items, 24, "n28").map((n) => n.id)).toEqual([...items.slice(0, 24).map((n) => n.id), "n28"]);
    expect(pageOf(items, 24, "n3")).toHaveLength(24);
  });
});
