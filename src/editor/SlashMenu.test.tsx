// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TableIcon, TerminalWindowIcon } from "@phosphor-icons/react";
import { SlashMenu } from "./SlashMenu";

function typeAt(text: Text, editor: HTMLElement) {
  const sel = window.getSelection()!;
  const caret = document.createRange();
  caret.setStart(text, text.length);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  act(() => void editor.dispatchEvent(new Event("input", { bubbles: true })));
}

describe("the / menu", () => {
  it("lists what matches after a / at a line start, and Enter swaps the /word for the pick", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const editor = document.body.appendChild(document.createElement("div"));
    editor.contentEditable = "true";
    const line = editor.appendChild(document.createElement("div"));
    const text = line.appendChild(document.createTextNode("/tab"));
    const insertTable = vi.fn();
    const items = [
      { label: "Code block", icon: TerminalWindowIcon, run: vi.fn() },
      { label: "Table", icon: TableIcon, run: insertTable },
    ];
    const ref = createRef<HTMLElement>() as { current: HTMLElement | null };
    ref.current = editor;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<SlashMenu editorRef={ref} items={items} />));

    typeAt(text, editor);
    const rows = [...document.querySelectorAll(".ui-slash-menu [role=menuitem]")].map((r) => r.textContent);
    expect(rows).toEqual(["Table"]);

    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(insertTable).toHaveBeenCalledOnce();
    expect(text.data).toBe("");
    expect(document.querySelector(".ui-slash-menu")).toBeNull();

    // In the middle of a word it is just a slash.
    text.data = "and/or";
    typeAt(text, editor);
    expect(document.querySelector(".ui-slash-menu")).toBeNull();

    act(() => root.unmount());
    host.remove();
    editor.remove();
  });
});
