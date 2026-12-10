// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ModernConfirm } from "../platform/modern/ModernConfirm";
import { AnchoredMenu } from "./AnchoredMenu";

function MenuButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Lane options
      </button>
      {open && (
        <AnchoredMenu
          anchor={new DOMRect(10, 10, 20, 20)}
          label="Lane"
          items={[{ key: "hide", label: "Hide from board", icon: null, onSelect: () => {} }]}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

describe("a menu", () => {
  it("gives focus back to the button that opened it when Escape closes it", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<MenuButton />));
    const button = host.querySelector("button")!;
    button.focus();
    act(() => button.click());
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");

    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    expect(document.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => root.unmount());
    host.remove();
  });

  it("clamps narrow menus anchored near the right edge so CSS min-width cannot cause horizontal overflow", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const rightAnchor = new DOMRect(window.innerWidth - 24, 100, 20, 20);
    act(() =>
      root.render(
        <AnchoredMenu
          anchor={rightAnchor}
          width={160}
          label="Priority"
          items={[
            { key: "high", label: "High", checked: false, onSelect: () => {} },
            { key: "normal", label: "Normal", checked: true, onSelect: () => {} },
            { key: "low", label: "Low", checked: false, onSelect: () => {} },
          ]}
          onClose={() => {}}
        />,
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(parseFloat(menu.style.minWidth)).toBe(0);
    expect(menu.style.width).toBe("160px");
    expect(parseFloat(menu.style.left) + parseFloat(menu.style.width)).toBeLessThanOrEqual(window.innerWidth - 8);
    act(() => root.unmount());
    host.remove();
  });
});

function MenuThatAsks() {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Lane options
      </button>
      {open && (
        <AnchoredMenu
          anchor={new DOMRect(10, 10, 20, 20)}
          label="Lane"
          items={[{ key: "delete", label: "Delete lane…", icon: null, onSelect: () => setAsking(true) }]}
          onClose={() => setOpen(false)}
        />
      )}
      {asking && <ModernConfirm title="Delete Later?" body="It has no notes." confirmLabel="Delete lane" onConfirm={() => setAsking(false)} onCancel={() => setAsking(false)} />}
    </>
  );
}

describe("a dialog opened from a menu", () => {
  it("gives focus back to the menu's button when it is cancelled", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<MenuThatAsks />));
    const button = host.querySelector("button")!;
    button.focus();
    act(() => button.click());
    act(() => document.querySelector<HTMLElement>("[role=menuitem]")!.click());
    expect(document.querySelector("[role=alertdialog]")).not.toBeNull();

    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => root.unmount());
    host.remove();
  });
});
