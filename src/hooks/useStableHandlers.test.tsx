// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useStableHandlers } from "./useStableHandlers";

it("keeps each handler's identity across renders while calling the latest one", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const seen: Array<{ onPick: (n: number) => number; onClose?: () => void }> = [];
  function Probe({ offset, closable }: { offset: number; closable: boolean }) {
    seen.push(useStableHandlers({ onPick: (n: number) => n + offset, onClose: closable ? () => {} : undefined }));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe offset={1} closable />));
  act(() => root.render(<Probe offset={10} closable={false} />));

  const [first, last] = [seen[0], seen.at(-1)!];
  expect(last.onPick).toBe(first.onPick);
  expect(first.onPick(1)).toBe(11);
  expect(last.onClose).toBeUndefined();
  act(() => root.unmount());
});
