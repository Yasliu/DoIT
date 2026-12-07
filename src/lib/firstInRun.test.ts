import { expect, it } from "vitest";
import { firstInRun } from "./firstInRun";

it("answers yes once per run, even to a page rebuilt within the run", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };

  expect(firstInRun("risen", "run-1", storage)).toBe(true);
  // The rebuilt canvas page shares the storage, not the memory.
  expect(firstInRun("risen", "run-1", storage)).toBe(false);
  expect(firstInRun("risen", "run-2", storage)).toBe(true);
});
