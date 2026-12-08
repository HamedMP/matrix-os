import { contrastRatio, mix } from './customization.js';
import type { ChromeColors, EditorThemeColors, TerminalThemeColors, UnifiedThemeVariant } from './theme-types.js';

/** Inputs of a data theme (spec 2773 T1-T2): canvas and accent derive the palette; tokens override single colours. */
export interface ThemeDerivationInput {
  canvas?: string;
  accent?: string;
  tokens?: Partial<Record<string, string>>;
  terminal?: Partial<Record<string, string>>;
  editor?: Partial<Record<string, string>>;
}

const HEX = /^#[\da-f]{6}$/i;
const onColor = (background: string) =>
  contrastRatio('#ffffff', background) >= contrastRatio('#0d0c0c', background) ? '#ffffff' : '#0d0c0c';

function pick<T extends object>(base: T, overrides: Partial<Record<string, string>> | undefined): T {
  if (!overrides) return base;
  const out = { ...base } as Record<string, string>;
  for (const [key, value] of Object.entries(overrides)) {
    if (Object.hasOwn(base, key) && typeof value === 'string' && HEX.test(value)) out[key] = value.toLowerCase();
  }
  return out as T;
}

/** Derives a full chrome, terminal and editor variant from a base variant plus a data theme's colours. */
export function deriveThemeVariant(base: UnifiedThemeVariant, input: ThemeDerivationInput): UnifiedThemeVariant {
  let chrome: ChromeColors = { ...base.chrome };
  let terminal: TerminalThemeColors = { ...base.terminal };
  let editor: EditorThemeColors = { ...base.editor };
  const canvas = input.canvas && HEX.test(input.canvas) ? input.canvas.toLowerCase() : null;
  if (canvas) {
    const fg = chrome.foreground;
    const surface = mix(canvas, fg, 0.04);
    const raised = mix(canvas, fg, 0.08);
    const line = mix(canvas, fg, 0.2);
    chrome = {
      ...chrome,
      background: canvas, card: surface, popover: canvas, modal: surface,
      secondary: raised, muted: raised, accent: raised,
      border: line, input: line, modalBorder: line,
      sidebar: mix(canvas, fg, 0.02), sidebarAccent: raised, sidebarBorder: line,
      surface0: canvas, surface1: canvas, surface2: surface, surface3: raised,
    };
    terminal = { ...terminal, background: canvas, cursorAccent: canvas, selectionBackground: line };
    editor = { ...editor, background: canvas, gutterBackground: canvas, lineHighlight: surface, selection: line };
  }
  const accent = input.accent && HEX.test(input.accent) ? input.accent.toLowerCase() : null;
  if (accent) {
    const on = onColor(accent);
    chrome = { ...chrome, primary: accent, primaryForeground: on, ring: accent, sidebarPrimary: accent, sidebarPrimaryForeground: on, sidebarRing: accent, chart1: accent };
    editor = { ...editor, cursor: accent };
  }
  return { chrome: pick(chrome, input.tokens), terminal: pick(terminal, input.terminal), editor: pick(editor, input.editor) };
}
