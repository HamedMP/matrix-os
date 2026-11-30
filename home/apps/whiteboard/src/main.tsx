import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "../../_shared/app-identities.css";
import "./styles.css";
import "../../_shared/matrix-brand.css";
import "@excalidraw/excalidraw/index.css";
import "./studio.css";

document.documentElement.dataset.app = "whiteboard";

const BoardWorkspace = lazy(async () => {
  const workspace = await import("./BoardWorkspace");
  return { default: workspace.BoardWorkspace };
});

const db = window.MatrixOS?.db;
const shared = window.MatrixOS?.sharedWhiteboard === true;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={<p className="wb-studio__empty">Opening Whiteboard…</p>}>
      {db?.saveWhiteboardScene ? <BoardWorkspace db={db} draftApi={shared ? undefined : window.MatrixOS?.whiteboardDrafts} shared={shared} /> : <App />}
    </Suspense>
  </StrictMode>,
);
