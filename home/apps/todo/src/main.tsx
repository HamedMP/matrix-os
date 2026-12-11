import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./design-refresh.css";
import "../../_shared/gallery-family.css";
import "../../_shared/app-identities.css";
import "../../_shared/matrix-brand.css";
import "./studio-todo.css";

document.documentElement.dataset.app = "todo";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
