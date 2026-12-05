// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTemplateChoice, type TemplateChoice } from "./useTemplateChoice";

const key = (init: Partial<React.KeyboardEvent>) => ({ preventDefault() {}, ...init }) as React.KeyboardEvent;

it("cycles templates with Tab and Shift+Tab, and removes a saved one with Ctrl+Shift+Backspace", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onDelete = vi.fn();
  let choice!: TemplateChoice;
  function Probe() {
    choice = useTemplateChoice([{ id: "mine", name: "Mine", content: "", updated_at: 0 }], onDelete);
    return null;
  }
  act(() => createRoot(document.createElement("div")).render(<Probe />));

  act(() => void choice.onKey(key({ key: "Tab" })));
  expect(choice.selected.id).toBe("daily-plan");
  act(() => void choice.onKey(key({ key: "Tab", shiftKey: true })));
  act(() => void choice.onKey(key({ key: "Tab", shiftKey: true })));
  expect(choice.selected.id).toBe("mine"); // wraps from Blank to the last one

  expect(choice.onKey(key({ key: "Backspace", ctrlKey: true }))).toBe(false); // deletes a word instead
  act(() => void choice.onKey(key({ key: "Backspace", ctrlKey: true, shiftKey: true })));
  expect(onDelete).toHaveBeenCalledWith("mine");
  expect(choice.selected.id).toBe("blank");
});
