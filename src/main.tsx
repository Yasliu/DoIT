// Dev in a plain browser only (see the module); first, so its stand-in backend answers every call.
import "./dev/preview";
import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "motion/react";
import { markPlatform } from "./platform";
import { reportPillLook } from "./platform/pillLook";
import { listenZoomWheel } from "./lib/zoomWheel";

markPlatform();

// Block browser-level page zoom from touchpad pinch and Ctrl+wheel anywhere in the app chrome;
// open note editors handle zoom locally on the note body.
listenZoomWheel((e) => {
  if (e.ctrlKey || e.metaKey) e.preventDefault();
});
for (const type of ["gesturestart", "gesturechange", "gestureend"] as const) {
  window.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// Force absolute transparency on root elements
document.documentElement.style.background = "transparent";
document.documentElement.style.backgroundColor = "transparent";
document.body.style.background = "transparent";
document.body.style.backgroundColor = "transparent";
const rootEl = document.getElementById("root");
if (rootEl) {
  rootEl.style.background = "transparent";
  rootEl.style.backgroundColor = "transparent";
}

const isTrayWindow = window.location.search.includes("window=tray");

// The UI and its styles load in a chunk of their own, so the theme set above is on the page
// before most of the code is parsed.
void import("./ui").then(({ Canvas, Dock }) => {
  // Measured again now that the styles the pill copies are loaded.
  if ("__TAURI_INTERNALS__" in window) reportPillLook();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      {/* Spring animations honour the system's reduced-motion setting too. */}
      <MotionConfig reducedMotion="user">{isTrayWindow ? <Dock /> : <Canvas />}</MotionConfig>
    </React.StrictMode>,
  );
});
