import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { bootTheme } from "./platform/theme";
import "./styles/index.css";

// Light or Dark before the first paint (forced, last known, or the OS), so nothing flashes the
// other mode while the computer's theme setting loads.
document.documentElement.dataset.theme = bootTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
