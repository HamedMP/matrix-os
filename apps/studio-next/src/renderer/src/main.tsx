import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { launchParams } from "./platform/launch";
import "./styles/index.css";

// Apply a forced theme before first paint so captures never flash the other mode.
if (launchParams.theme) document.documentElement.dataset.theme = launchParams.theme;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
