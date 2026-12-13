import { useEffect, useState } from "react";

function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => typeof document === "undefined" || document.hasFocus());
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => { window.removeEventListener("focus", on); window.removeEventListener("blur", off); };
  }, []);
  return focused;
}

/**
 * The macOS close light drawn by Studio while the sidebar is collapsed (Figma collapsed shell): the window hides its
 * native traffic lights and keeps only this one. Gray while the window is in the background, × on hover, like macOS.
 */
export function WindowCloseButton({ onClose }: { onClose: () => void }) {
  const focused = useWindowFocused();
  return (
    <button type="button" className="st-window-close" aria-label="Close window" data-focused={focused ? "" : undefined} onClick={onClose}>
      <svg viewBox="0 0 12 12" aria-hidden><path d="M4 4l4 4M8 4l-4 4" /></svg>
    </button>
  );
}
