// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useKeptIds } from "./useKeptIds";

it("keeps an id once it has been visible, and adds new ones in the same render", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const seen: string[][] = [];
  function Probe({ visible }: { visible: string[] }) {
    seen.push([...useKeptIds(visible)].sort());
    return null;
  }
  const root = createRoot(document.createElement("div"));

  act(() => root.render(<Probe visible={["overdue", "open"]} />));
  act(() => root.render(<Probe visible={["open"]} />));
  expect(seen.at(-1)).toEqual(["open", "overdue"]);

  seen.length = 0;
  act(() => root.render(<Probe visible={["open", "today"]} />));
  expect(seen.at(-1)).toEqual(["open", "overdue", "today"]);
  act(() => root.unmount());
});
