// Dev in a plain browser only (see the module); first, so its stand-in backend answers every call.
import "./dev/preview";
import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "motion/react";
import "./styles/globals.css";
import "./platform/modern/modern.css";
import App from "./App";
import { TrayCompanion } from "./components/TrayCompanion";
import { markPlatform } from "./platform";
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

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* Spring animations honour the system's reduced-motion setting too. */}
    <MotionConfig reducedMotion="user">{isTrayWindow ? <TrayCompanion /> : <App />}</MotionConfig>
  </React.StrictMode>,
);
