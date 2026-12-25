// Built-in terminal looks (spec 2772 T1). The first six are Figma 19.1
// (3113:57957): background, foreground and accent taken from the frame. The
// rest are the legacy palettes users already have saved, under the ids the
// appearance migration maps them to (`matrix` → `matrix-classic`, P10k ids kept).
// Built-in ids are reserved: a user or imported theme with one gets `-2`.
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";

const RAW = [
  {
    "id": "matrix-light",
    "name": "Matrix Light",
    "base": "light",
    "palette": {
      "black": "#1C1F1A",
      "red": "#B23A2E",
      "green": "#2F7D4F",
      "yellow": "#8A6A12",
      "blue": "#2F5FA8",
      "magenta": "#7A4AA0",
      "cyan": "#1F7A7A",
      "white": "#D8DAD2",
      "brightBlack": "#6B6F66",
      "brightRed": "#C8493C",
      "brightGreen": "#3A9461",
      "brightYellow": "#A67F1A",
      "brightBlue": "#3B73C4",
      "brightMagenta": "#9060B8",
      "brightCyan": "#2A9090",
      "brightWhite": "#F4F4EF"
    },
    "background": "#FBFBF8",
    "foreground": "#1C1F1A",
    "cursor": "#2F7D4F",
    "selection": "#DCE8DD"
  },
  {
    "id": "matrix-night",
    "name": "Matrix Night",
    "base": "dark",
    "palette": {
      "black": "#0F1411",
      "red": "#E06C64",
      "green": "#6FD08C",
      "yellow": "#D9B45A",
      "blue": "#7AA7E8",
      "magenta": "#C08CE0",
      "cyan": "#5CC8C0",
      "white": "#D8E0D6",
      "brightBlack": "#4C5A50",
      "brightRed": "#F08A82",
      "brightGreen": "#8FE3A6",
      "brightYellow": "#EACB7A",
      "brightBlue": "#9ABFF2",
      "brightMagenta": "#D3A8EE",
      "brightCyan": "#7ADCD4",
      "brightWhite": "#F2F6F1"
    },
    "background": "#0F1411",
    "foreground": "#D8E0D6",
    "cursor": "#6FD08C",
    "selection": "#2A3A30"
  },
  {
    "id": "paper",
    "name": "Paper",
    "base": "light",
    "palette": {
      "black": "#3A3428",
      "red": "#B5562C",
      "green": "#5F7A2E",
      "yellow": "#9A6E14",
      "blue": "#3E5F8A",
      "magenta": "#87507A",
      "cyan": "#2F7570",
      "white": "#D9D1BE",
      "brightBlack": "#7A7262",
      "brightRed": "#C9683C",
      "brightGreen": "#6F8C38",
      "brightYellow": "#B08220",
      "brightBlue": "#4C71A0",
      "brightMagenta": "#9C6290",
      "brightCyan": "#3A8A84",
      "brightWhite": "#FBF8F1"
    },
    "background": "#F4EFE4",
    "foreground": "#3A3428",
    "cursor": "#B5562C",
    "selection": "#E6DCC6"
  },
  {
    "id": "midnight",
    "name": "Midnight",
    "base": "dark",
    "palette": {
      "black": "#0B1020",
      "red": "#FF757F",
      "green": "#C3E88D",
      "yellow": "#FFC777",
      "blue": "#82AAFF",
      "magenta": "#C099FF",
      "cyan": "#86E1FC",
      "white": "#C8D3F5",
      "brightBlack": "#444A73",
      "brightRed": "#FF8D94",
      "brightGreen": "#D2F0A6",
      "brightYellow": "#FFD597",
      "brightBlue": "#9AB8FF",
      "brightMagenta": "#D0B0FF",
      "brightCyan": "#A2EAFD",
      "brightWhite": "#E4EAFB"
    },
    "background": "#0B1020",
    "foreground": "#C8D3F5",
    "cursor": "#82AAFF",
    "selection": "#1E2A4A"
  },
  {
    "id": "forest",
    "name": "Forest",
    "base": "dark",
    "palette": {
      "black": "#102018",
      "red": "#E07A5F",
      "green": "#8FC27A",
      "yellow": "#E0B85A",
      "blue": "#6FA8C7",
      "magenta": "#B48EAD",
      "cyan": "#7CC4B0",
      "white": "#CFE3D2",
      "brightBlack": "#4A6352",
      "brightRed": "#F0927A",
      "brightGreen": "#A8D492",
      "brightYellow": "#EDCB7A",
      "brightBlue": "#8ABCD8",
      "brightMagenta": "#C8A6C2",
      "brightCyan": "#96D6C4",
      "brightWhite": "#EEF6EF"
    },
    "background": "#102018",
    "foreground": "#CFE3D2",
    "cursor": "#E0B85A",
    "selection": "#233A2C"
  },
  {
    "id": "high-contrast",
    "name": "High contrast",
    "base": "dark",
    "palette": {
      "black": "#000000",
      "red": "#FF5555",
      "green": "#55FF55",
      "yellow": "#FFD400",
      "blue": "#5C9DFF",
      "magenta": "#FF55FF",
      "cyan": "#55FFFF",
      "white": "#FFFFFF",
      "brightBlack": "#A0A0A0",
      "brightRed": "#FF8080",
      "brightGreen": "#80FF80",
      "brightYellow": "#FFE566",
      "brightBlue": "#8AB8FF",
      "brightMagenta": "#FF80FF",
      "brightCyan": "#80FFFF",
      "brightWhite": "#FFFFFF"
    },
    "background": "#000000",
    "foreground": "#FFFFFF",
    "cursor": "#FFD400",
    "selection": "#4A4A00"
  },
  {
    "id": "matrix-classic",
    "name": "Matrix Classic",
    "base": "dark",
    "palette": {
      "black": "#020A02",
      "red": "#2FBF55",
      "green": "#2FBF55",
      "yellow": "#5BF08A",
      "blue": "#1FB04E",
      "magenta": "#39FF6A",
      "cyan": "#39FF6A",
      "white": "#2FBF55",
      "brightBlack": "#176B30",
      "brightRed": "#5BF08A",
      "brightGreen": "#39FF6A",
      "brightYellow": "#9BFF8F",
      "brightBlue": "#5BF08A",
      "brightMagenta": "#8DFFAA",
      "brightCyan": "#B3FFC6",
      "brightWhite": "#D8FFD9"
    },
    "background": "#020A02",
    "foreground": "#2FBF55",
    "cursor": "#39FF6A",
    "selection": "#444444"
  },
  {
    "id": "powerlevel10k-lean",
    "name": "P10k Lean",
    "base": "dark",
    "palette": {
      "black": "#1D2021",
      "red": "#EA6962",
      "green": "#A9B665",
      "yellow": "#D8A657",
      "blue": "#7DAEA3",
      "magenta": "#D3869B",
      "cyan": "#89B482",
      "white": "#D4BE98",
      "brightBlack": "#665C54",
      "brightRed": "#EA6962",
      "brightGreen": "#A9B665",
      "brightYellow": "#D8A657",
      "brightBlue": "#7DAEA3",
      "brightMagenta": "#D3869B",
      "brightCyan": "#89B482",
      "brightWhite": "#F2E5BC"
    },
    "background": "#1D2021",
    "foreground": "#D4BE98",
    "cursor": "#A9B665",
    "selection": "#444444"
  },
  {
    "id": "powerlevel10k-lean-8-colors",
    "name": "P10k Lean \u00b7 8 colors",
    "base": "dark",
    "palette": {
      "black": "#000000",
      "red": "#CC5555",
      "green": "#55AA55",
      "yellow": "#CDCD55",
      "blue": "#5555CC",
      "magenta": "#CC55CC",
      "cyan": "#55CCCC",
      "white": "#CCCCCC",
      "brightBlack": "#555555",
      "brightRed": "#FF5555",
      "brightGreen": "#55FF55",
      "brightYellow": "#FFFF55",
      "brightBlue": "#5555FF",
      "brightMagenta": "#FF55FF",
      "brightCyan": "#55FFFF",
      "brightWhite": "#FFFFFF"
    },
    "background": "#111111",
    "foreground": "#CCCCCC",
    "cursor": "#55FF55",
    "selection": "#444444"
  },
  {
    "id": "powerlevel10k-classic",
    "name": "P10k Classic",
    "base": "dark",
    "palette": {
      "black": "#181825",
      "red": "#F38BA8",
      "green": "#A6E3A1",
      "yellow": "#F9E2AF",
      "blue": "#89B4FA",
      "magenta": "#F5C2E7",
      "cyan": "#94E2D5",
      "white": "#BAC2DE",
      "brightBlack": "#585B70",
      "brightRed": "#F38BA8",
      "brightGreen": "#A6E3A1",
      "brightYellow": "#F9E2AF",
      "brightBlue": "#89B4FA",
      "brightMagenta": "#F5C2E7",
      "brightCyan": "#94E2D5",
      "brightWhite": "#CDD6F4"
    },
    "background": "#1E1E2E",
    "foreground": "#CDD6F4",
    "cursor": "#89B4FA",
    "selection": "#444444"
  },
  {
    "id": "powerlevel10k-rainbow",
    "name": "P10k Rainbow",
    "base": "dark",
    "palette": {
      "black": "#070B14",
      "red": "#FF5C7C",
      "green": "#5AF78E",
      "yellow": "#F3F99D",
      "blue": "#57C7FF",
      "magenta": "#FF6AC1",
      "cyan": "#9AEDFE",
      "white": "#E6E6E6",
      "brightBlack": "#686868",
      "brightRed": "#FF7092",
      "brightGreen": "#69FF94",
      "brightYellow": "#FFFFA5",
      "brightBlue": "#6DD5FF",
      "brightMagenta": "#FF92DF",
      "brightCyan": "#A4FFFF",
      "brightWhite": "#FFFFFF"
    },
    "background": "#0B1020",
    "foreground": "#E6E6E6",
    "cursor": "#57C7FF",
    "selection": "#444444"
  },
  {
    "id": "powerlevel10k-pure",
    "name": "P10k Pure",
    "base": "dark",
    "palette": {
      "black": "#1B1D1E",
      "red": "#F92672",
      "green": "#A6E22E",
      "yellow": "#FD971F",
      "blue": "#66D9EF",
      "magenta": "#AE81FF",
      "cyan": "#38CCD1",
      "white": "#D7D7D7",
      "brightBlack": "#75715E",
      "brightRed": "#FF669D",
      "brightGreen": "#BEED5F",
      "brightYellow": "#E6DB74",
      "brightBlue": "#89E4F4",
      "brightMagenta": "#C6A3FF",
      "brightCyan": "#66E5E8",
      "brightWhite": "#F8F8F2"
    },
    "background": "#1B1D1E",
    "foreground": "#D7D7D7",
    "cursor": "#AE81FF",
    "selection": "#444444"
  }
] as const;

export const BUILTIN_TERMINAL_THEMES: readonly TerminalTheme[] = RAW.map((theme) =>
  TerminalThemeSchema.parse({ ...theme, source: "builtin" }));

export const BUILTIN_TERMINAL_THEME_IDS: ReadonlySet<string> = new Set(BUILTIN_TERMINAL_THEMES.map((theme) => theme.id));

/** The defaults the appearance doc starts with: follow the app, these two looks. */
export const DEFAULT_LIGHT_THEME_ID = "matrix-light";
export const DEFAULT_DARK_THEME_ID = "matrix-night";

/** Legacy `shellThemeId` values to built-in ids (spec 2772 "Migrate"). */
export function legacyShellThemeToThemeId(shellThemeId: string): string | undefined {
  if (shellThemeId === "dark") return "matrix-night";
  if (shellThemeId === "light") return "matrix-light";
  if (shellThemeId === "matrix") return "matrix-classic";
  return BUILTIN_TERMINAL_THEME_IDS.has(shellThemeId) ? shellThemeId : undefined;
}
