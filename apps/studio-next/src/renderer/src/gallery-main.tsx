import { Gallery } from "@matrix-os/studio-ui/gallery";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";

// The design-system gallery (dev page /gallery.html): every @matrix-os/studio-ui component, Light and Dark.
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
