import { deriveThemeVariant } from './derive.js';
import { matrix } from './matrix.js';
import type { UnifiedThemeDefinition } from './theme-types.js';

/** The four Studio v2 built-ins from Figma 3g.13 (spec 2773 T5, open question 7: added, none retired). */
function studioTheme(id: string, name: string, light: { canvas: string; accent: string }, dark: { canvas: string; accent: string }): UnifiedThemeDefinition {
  return { id, name, light: deriveThemeVariant(matrix.light!, light), dark: deriveThemeVariant(matrix.dark!, dark) };
}

export const paper = studioTheme('paper', 'Paper', { canvas: '#f7f3ea', accent: '#7a4e1d' }, { canvas: '#1d1a16', accent: '#d9a35b' });
export const midnight = studioTheme('midnight', 'Midnight', { canvas: '#eef1f8', accent: '#3550c8' }, { canvas: '#0d1220', accent: '#7c94ff' });
export const forest = studioTheme('forest', 'Forest', { canvas: '#eef4ee', accent: '#1f6b46' }, { canvas: '#0f1d17', accent: '#56c08b' });
export const sunset = studioTheme('sunset', 'Sunset', { canvas: '#fbf0e8', accent: '#b4441f' }, { canvas: '#22140f', accent: '#f0855a' });
