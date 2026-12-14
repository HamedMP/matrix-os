import { useEffect } from "react";

export function instant(doc: Document = document) {
  doc.documentElement.dataset.stLibInput = "key";
}

export function useLibraryMotion() {
  useEffect(() => {
    const key = () => instant(document);
    const pointer = () => { document.documentElement.dataset.stLibInput = "pointer"; };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("studio-library-command", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("studio-library-command", key, true);
      delete document.documentElement.dataset.stLibInput;
    };
  }, []);
}
