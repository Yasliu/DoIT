/** The canvas and dock windows with their styles, loaded by main.tsx in a chunk of their own. */
import "./styles/globals.css";
import "./platform/modern/modern.css";

export { default as Canvas } from "./App";
export { TrayCompanion as Dock } from "./components/TrayCompanion";
