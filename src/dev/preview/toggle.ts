/** Plain DOM, so it looks the same under either design and never borrows their styles. */
export function mountToggle<T extends string>(groups: Array<{ param: string; current: T; options: Array<[T, string]> }>): void {
  const bar = document.createElement("div");
  bar.setAttribute("data-preview-toggle", "");
  Object.assign(bar.style, {
    position: "fixed",
    left: "50%",
    bottom: "12px",
    transform: "translateX(-50%)",
    zIndex: "2147483647",
    display: "flex",
    gap: "8px",
    font: "12px/1 system-ui, sans-serif",
  });
  for (const group of groups) {
    const track = document.createElement("div");
    Object.assign(track.style, { display: "flex", padding: "3px", borderRadius: "8px", background: "#d4d4d8", gap: "2px" });
    for (const [value, label] of group.options) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      const active = value === group.current;
      Object.assign(button.style, {
        border: "0",
        borderRadius: "6px",
        padding: "6px 10px",
        cursor: "pointer",
        color: "#18181b",
        background: active ? "#ffffff" : "transparent",
        boxShadow: active ? "0 1px 2px rgb(0 0 0 / 0.15)" : "none",
        font: "inherit",
        whiteSpace: "nowrap",
      });
      button.addEventListener("click", () => {
        const url = new URL(window.location.href);
        url.searchParams.set(group.param, value);
        window.location.assign(url);
      });
      track.append(button);
    }
    bar.append(track);
  }
  const mount = () => document.body.append(bar);
  if (document.body) mount();
  else window.addEventListener("DOMContentLoaded", mount, { once: true });
}
