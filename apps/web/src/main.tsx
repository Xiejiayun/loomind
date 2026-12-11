import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import "./tokens.css";
import "./app-shell.css";
import { installChunkRecoveryListener } from "./chunk-recovery.js";
import { App } from "./App.js";

installChunkRecoveryListener();

// Load editorial serif fonts asynchronously without blocking first paint or violating strict CSP.
const GOOGLE_FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Noto+Serif+SC:wght@400;500;600&display=swap";
const scheduleFonts = () => {
  if (document.querySelector(`link[href="${GOOGLE_FONTS_HREF}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = GOOGLE_FONTS_HREF;
  document.head.appendChild(link);
};
if (typeof window !== "undefined") {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(scheduleFonts, { timeout: 2000 });
  } else {
    window.setTimeout(scheduleFonts, 0);
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
