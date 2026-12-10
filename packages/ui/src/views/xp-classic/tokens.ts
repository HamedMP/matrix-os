/** XP Classic's own tokens (the same values as the Web shell's --xp-* skin), so it renders identically on Electron. */
export const XP = {
  blueDark: "#0058e6",
  blueLight: "#3a93ff",
  titlebar: "linear-gradient(to bottom, #0058e6 0%, #3a93ff 50%, #0058e6 100%)",
  titlebarInactive: "linear-gradient(to bottom, #7a96df 0%, #a6b9ee 50%, #7a96df 100%)",
  chrome: "#ece9d8",
  bevelLight: "#ffffff",
  bevelDark: "#716f64",
  start: "linear-gradient(to bottom, #3c8f3c 0%, #5eb85e 45%, #378c37 100%)",
  desktop: "linear-gradient(to bottom, #3a7bd5 0%, #6fa8ea 55%, #5c9d3b 55%, #3d7a24 100%)",
  font: 'Tahoma, "Segoe UI", sans-serif',
} as const;
