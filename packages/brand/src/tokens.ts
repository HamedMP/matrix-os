export const palette = {
  surfaceInverse: "#0D0C0C",
  forest: "#434E3F",
  forestDeep: "#2E3A2A",
  deep: "#32352E",
  cream: "#E0E1CA",
  ember: "#D06F25",
  pageBg: "#EEEEE2",
  card: "#FCFCF8",
  border: "#DCD9CC",
  mutedFg: "#5C5A4F",
  subtle: "#7A7768",
  brandInk: "#1F2D1D",
  brandTeal: "#0E3522",
  brandGold: "#F1C379",
  brandCoral: "#D06E53",
  brandMuted: "#7A786B",
} as const;

/** Loading motion palette from Desktop-app Figma 518:16718. */
export const bootGradientColors = ["#647141", "#BED77B", "#F1C377", "#EAB6A7", "#C6D8E3", "#6D777D", "#647141"] as const;

export const fonts = {
  display: "var(--font-serif-display), 'Instrument Serif', Georgia, serif",
  sans: "var(--font-instrument), 'Instrument Sans', system-ui, sans-serif",
  heading: "var(--font-bricolage), 'Bricolage Grotesque', sans-serif",
  ui: "var(--font-geist-sans), Geist, system-ui, sans-serif",
  machine: "var(--font-geist-mono), 'Geist Mono', monospace",
} as const;

/** Desktop and device-onboarding palette from the current Matrix product brand. */
export const desktopPalette = {
  forest: "#0E3422",
  forestDeep: "#092417",
  stageStart: "#16472F",
  forestHover: "#174D34",
  coral: "#D06E53",
  gold: "#F1C379",
  green: "#BED77B",
  blue: "#C5D6E2",
  paper: "#FCFCF8",
  canvas: "#F1F4E8",
  surfaceMuted: "#F7F8F1",
  textMuted: "#536259",
  danger: "#9F3F2C",
} as const;

export const desktopFonts = {
  display: '"Bricolage Grotesque", Geist, ui-sans-serif, system-ui, sans-serif',
  sans: 'Geist, ui-sans-serif, system-ui, sans-serif',
  mono: '"Geist Mono", ui-monospace, "SFMono-Regular", Consolas, monospace',
} as const;

/** Apps surfaces from Desktop-app Figma 1734:5767 and 1741:107. */
export const appGalleryPalette = {
  paper: '#FFFEFC', canvas: '#FFFFFF', ink: '#242323', textMuted: '#635F5F',
  subtle: '#827D7D', border: '#EBEAE6', surfaceMuted: '#FAF9F7', action: '#171717',
  green: '#F3F7EC', gold: '#FCF5E8', teal: '#EEF7F2', blue: '#EDF4F8',
} as const;

/** Compact onboarding checklist tokens shared by landing-adjacent shells. */
export const onboardingChecklist = {
  colors: {
    surface: "#FFFFFF",
    border: "#EBEAE6",
    text: "#141413",
    subtleText: "#96968F",
    progressTrack: "#E1E1D8",
    progressFill: "#2E3A2A",
    completed: "#434E3F",
  },
  fontFamily: '"Inter", sans-serif',
  shadow: "0 10px 24px -4px rgba(0, 0, 0, 0.04)",
} as const;

export const cardShadow = "0 0 7.5rem 0 rgba(50, 53, 46, 0.09)";
export const cardShadowSmall = "0 0 3rem 0 rgba(50, 53, 46, 0.07)";

export const radii = { control: "0.625rem", card: "12px", pill: "999px" } as const;

export const typeScale = {
  display: "clamp(2.5rem, 6vw, 4.4rem)",
  h1: "2rem",
  h2: "1.5rem",
  body: "1rem",
  caption: "0.8125rem",
} as const;

// Status tones for StatusPill — forest/ember tints with semantic foregrounds.
export const statusTones = {
  connected: { bg: "rgba(67, 78, 63, 0.08)", fg: "#3B6D11" },
  ready: { bg: "rgba(67, 78, 63, 0.08)", fg: "#3B6D11" },
  pending: { bg: "rgba(208, 111, 37, 0.10)", fg: "#993C1D" },
} as const;

// On-dark foreground (cream text on the deep CTA / light SectionTitle).
export const lightFg = "#FAFAF5";
/** On-dark text for the boot screen when it must explain a wait (waking, capacity). */
export const bootScreenText = {
  fg: lightFg,
  muted: "rgba(250, 250, 245, 0.72)",
  actionBorder: "rgba(250, 250, 245, 0.35)",
  actionHover: "rgba(250, 250, 245, 0.08)",
} as const;
// Translucent card surface for the outline CTA.
export const cardTranslucent = "rgba(252, 252, 248, 0.7)";

/** Product scale from matrix-os-design-library, October 2026. */
export const productColors = {
  paper: "#fafafa", card: "#f3f2f2", line: "#c8c6c6", muted: "#635f5f",
  ink: "#242323", night: "#0d0c0c", darkLine: "#413e3e", darkMuted: "#a8a4a4",
  green: "#748e59", greenLight: "#bed77b", greenDark: "#475926",
  gold: "#e0aa52", goldLight: "#f1c379", goldDark: "#775622",
  coral: "#ba5236", coralLight: "#da9481", coralDark: "#8f432d",
  teal: "#288a5b", tealLight: "#5ec996", tealDark: "#1b6541",
  blue: "#3b85ba", blueLight: "#9dbfd7", blueDark: "#306991",
} as const;

/** Exact product scales from matrix-os-design-library (designer review, October 2026). */
export const productScales = {
  neutral: { 25: "#fafafa", 50: "#f5f5f5", 100: "#f3f2f2", 200: "#e1e0e0", 300: "#c8c6c6", 400: "#a8a4a4", 500: "#827d7d", 600: "#635f5f", 700: "#413e3e", 800: "#242323", 900: "#0d0c0c" },
  green: { 25: "#f9fbf5", 50: "#f4f7ed", 100: "#e4edd4", 200: "#cee0ae", 300: "#bed77b", 400: "#9ac059", 500: "#748e59", 600: "#62783a", 700: "#475926", 800: "#2b3715", 900: "#171f0a" },
  teal: { 25: "#f7fbf9", 50: "#eef7f2", 100: "#c9e8d9", 200: "#97d8b9", 300: "#5ec996", 400: "#34b275", 500: "#288a5b", 600: "#1b6541", 700: "#13492f", 800: "#0e3422", 900: "#061810" },
  gold: { 25: "#fefaf3", 50: "#fcf5e8", 100: "#faead1", 200: "#f6daac", 300: "#f1c379", 400: "#e0aa52", 500: "#d2932d", 600: "#a37429", 700: "#775622", 800: "#4d3919", 900: "#251c0e" },
  coral: { 25: "#fdf7f5", 50: "#faeeeb", 100: "#f2d6cf", 200: "#e6b5a8", 300: "#da9481", 400: "#d06e53", 500: "#ba5236", 600: "#8f432d", 700: "#6b3324", 800: "#442118", 900: "#25130e" },
  blue: { 25: "#f6f9fb", 50: "#edf3f7", 100: "#c5d6e2", 200: "#9dbfd7", 300: "#71a9d0", 400: "#5ca0d1", 500: "#3b85ba", 600: "#306991", 700: "#254d6a", 800: "#193143", 900: "#0f1b24" },
} as const;
