import { contrastRatio, FONT_OPTIONS, mix, MONO_FONT_OPTIONS } from './customization.js';
import { getThemeVariant } from './index.js';
import type { ChromeColors } from './theme-types.js';
import { STUDIO_TOKENS, type StudioThemeMode, type StudioTokenKey } from '../studio/tokens.js';

/**
 * The theme chosen in Settings → Appearance, carried onto Studio chrome. Studio reads only the Figma
 * `--studio-*` tokens, so Web `useTheme` and both Electron painters set these overrides on the root
 * next to the palette variables Desktop and Canvas read. The default Matrix theme returns none, so
 * Studio stays Figma-exact; a palette retints the neutral tokens, and an accent moves the primary action.
 */
const NEUTRAL_KEYS = [
  'surface-base', 'surface-chrome', 'surface-hover', 'surface-raised', 'surface-sunken',
  'sidebar-hover', 'sidebar-selected', 'border-default', 'border-strong', 'action-secondary',
  'chat-user-bubble', 'ring', 'text-primary', 'text-muted', 'text-faint', 'term-bg', 'term-fg', 'term-dim',
] as const satisfies readonly StudioTokenKey[];
const ACCENT_KEYS = ['action-primary', 'action-primary-fg'] as const satisfies readonly StudioTokenKey[];

export const STUDIO_PALETTE_PROPERTIES: readonly string[] = [...NEUTRAL_KEYS, ...ACCENT_KEYS].map((key) => `--studio-${key}`);

const level = (hex: string) => [1, 3, 5].reduce((sum, at) => sum + parseInt(hex.slice(at, at + 2), 16), 0) / 3;

/** Where a Figma neutral sits between Studio's surface (0) and its ink (1) in this mode. */
function figmaPosition(mode: StudioThemeMode, key: StudioTokenKey): number {
  const figma = STUDIO_TOKENS[mode];
  const base = level(figma['surface-base']);
  const t = (level(figma[key].slice(0, 7)) - base) / (level(figma['text-primary']) - base);
  return Math.min(1, Math.max(0, t));
}

/** Muted text keeps WCAG AA on the palette surface: move it toward the ink until it passes. */
function readableMuted(background: string, foreground: string, start: number): string {
  for (let t = start; t < 1; t += 0.02) {
    const color = mix(background, foreground, t);
    if (contrastRatio(color, background) >= 4.5) return color;
  }
  return foreground;
}

/** `--studio-*` overrides for the painted chrome; empty for the default Matrix theme. */
export function studioPaletteVars(chrome: ChromeColors, mode: StudioThemeMode): Record<string, string> {
  const matrix = getThemeVariant('matrix', mode).chrome;
  const vars: Record<string, string> = {};
  if (chrome.background !== matrix.background || chrome.foreground !== matrix.foreground) {
    for (const key of NEUTRAL_KEYS) {
      const figma = STUDIO_TOKENS[mode][key];
      // A translucent Figma neutral (Dark borders) stays translucent over the palette ink.
      vars[`--studio-${key}`] = figma.length === 9
        ? chrome.foreground + figma.slice(7)
        : mix(chrome.background, chrome.foreground, figmaPosition(mode, key));
    }
    vars['--studio-text-muted'] = readableMuted(chrome.background, chrome.foreground, figmaPosition(mode, 'text-muted'));
  }
  if (chrome.primary !== matrix.primary || chrome.primaryForeground !== matrix.primaryForeground) {
    vars['--studio-action-primary'] = chrome.primary;
    vars['--studio-action-primary-fg'] = chrome.primaryForeground;
  }
  return vars;
}

const STUDIO_FONT_PROPERTIES = ['--studio-font-sans', '--studio-font-mono'] as const;

/**
 * The Appearance fonts carried onto Studio. Studio's Figma fonts are Geist and Geist Mono; the
 * Appearance defaults (Geist, JetBrains Mono) keep them, and only a font the owner picked overrides.
 */
export function studioFontVars(fontId: string, monoFontId: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const sans = FONT_OPTIONS.find((option) => option.id === fontId);
  const mono = MONO_FONT_OPTIONS.find((option) => option.id === monoFontId);
  if (sans && sans.id !== FONT_OPTIONS[0].id) vars['--studio-font-sans'] = sans.family;
  if (mono && mono.id !== MONO_FONT_OPTIONS[0].id) vars['--studio-font-mono'] = mono.family;
  return vars;
}

export function paintStudioFonts(style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>, vars: Record<string, string>): void {
  for (const name of STUDIO_FONT_PROPERTIES) {
    const value = vars[name];
    if (value) style.setProperty(name, value);
    else style.removeProperty(name);
  }
}

/** Sets the overrides on the root style and removes any a previous theme left behind. */
export function paintStudioPalette(style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>, vars: Record<string, string>): void {
  for (const name of STUDIO_PALETTE_PROPERTIES) {
    const value = vars[name];
    if (value) style.setProperty(name, value);
    else style.removeProperty(name);
  }
}
