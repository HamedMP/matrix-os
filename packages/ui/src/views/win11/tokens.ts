/** Win11's own tokens (the same look as the Web shell's win11 skin), so it renders identically on Electron. */
export const WIN11 = {
  desktop: "radial-gradient(ellipse at 30% 40%, #9cc3f5 0%, #4a7fd8 45%, #1d3f8f 100%)",
  surface: "#f3f3f3",
  taskbar: "rgba(243, 243, 243, 0.86)",
  border: "rgba(0, 0, 0, 0.12)",
  accent: "#005fb8",
  text: "#1b1b1b",
  muted: "#5f5f5f",
  font: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
} as const;
