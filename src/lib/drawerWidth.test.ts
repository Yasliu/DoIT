import { describe, expect, it } from "vitest";
import { readDrawerWidth, saveDrawerWidth } from "./drawerWidth";

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
};

describe("the note sheet's width", () => {
  it("opens wider on the Board, and each layout keeps the width it was dragged to", () => {
    const store = memory();
    // A width chosen before the Board existed still holds By shelf.
    store.setItem("doit.drawer_width", "500");
    expect(readDrawerWidth("shelf", 1920, store)).toBe(500);
    expect(readDrawerWidth("board", 1920, store)).toBe(760);
    expect(readDrawerWidth("board", 1440, store)).toBeGreaterThan(readDrawerWidth("shelf", 1440, memory()));

    saveDrawerWidth("board", 900, store);
    expect(readDrawerWidth("board", 1920, store)).toBe(900);
    expect(readDrawerWidth("shelf", 1920, store)).toBe(500);
  });
});
