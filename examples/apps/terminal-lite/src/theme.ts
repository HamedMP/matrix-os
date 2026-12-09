import type { ITheme } from "@xterm/xterm";

const NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;
/** From the colour scales in DESIGN.md, dark enough on light and light enough on dark. */
const ON_LIGHT = [
  "#242323", "#8F432D", "#1B6541", "#775622", "#306991", "#6B3324", "#13492F", "#635F5F",
  "#635F5F", "#BA5236", "#62783A", "#A37429", "#254D6A", "#8F432D", "#1B6541", "#413E3E",
];
const ON_DARK = [
  "#635F5F", "#DA9481", "#BED77B", "#F1C379", "#71A9D0", "#E6B5A8", "#97D8B9", "#E1E0E0",
  "#A8A4A4", "#E6B5A8", "#CEE0AE", "#F6DAAC", "#9DBFD7", "#F2D6CF", "#C9E8D9", "#FFFFFF",
];

function isLight(color: string): boolean {
  const [red = 255, green = 255, blue = 255] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return red * 0.299 + green * 0.587 + blue * 0.114 > 140;
}

/** Terminal colours from the pane's own computed colours, so they follow the Matrix theme. */
export function readTheme(pane: Element): ITheme {
  const { backgroundColor, color } = getComputedStyle(pane);
  const ansi = isLight(backgroundColor) ? ON_LIGHT : ON_DARK;
  return {
    background: backgroundColor, foreground: color, cursor: color, cursorAccent: backgroundColor,
    selectionBackground: isLight(backgroundColor) ? "#C5D6E2" : "#254D6A",
    ...Object.fromEntries(NAMES.map((name, index) => [name, ansi[index]])),
  };
}

/** Matrix replaces its injected style when the theme changes. Returns a function that stops watching. */
export function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  observer.observe(document.documentElement, { attributes: true });
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    dark.removeEventListener("change", onChange);
  };
}
