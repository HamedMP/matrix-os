/**
 * What safe mode draws and how it is reached (spec 2797 → Protected core):
 * the Matrix default theme and composer, a view without owner-made blocks,
 * and the fixed shortcut. Pure; the store, hooks and banner are in
 * `SafeMode.tsx`.
 */
import type { BlackboardView, ComposerSettings, Space, Theme, ViewNode } from "@matrix-os/contracts/blackboard";

export const DEFAULT_THEME: Theme = { preset: "night" };
export const DEFAULT_COMPOSER: ComposerSettings = { rest: "center", voice: "tap", model: "auto" };
const OWNER_BLOCK = /^owner\./;

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The fixed shortcut: Cmd+Option+S on a Mac, Ctrl+Alt+S elsewhere. AltGr (typing on some layouts) never counts. */
export function isSafeModeShortcut(event: Pick<KeyboardEvent, "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "getModifierState">): boolean {
  if (event.code !== "KeyS" || !event.altKey || event.shiftKey || event.getModifierState("AltGraph")) return false;
  return isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export function safeModeShortcutLabel(): string {
  return isMac() ? "⌘⌥S" : "Ctrl+Alt+S";
}

function withoutOwnerBlocks(node: ViewNode): ViewNode {
  if (!node.children) return node;
  return { ...node, children: node.children.filter((child) => !OWNER_BLOCK.test(child.type)).map(withoutOwnerBlocks) };
}

/** The view as safe mode draws it: every owner-made block left out, everything else as saved. */
export function safeModeView(view: BlackboardView | null): BlackboardView | null {
  if (!view) return view;
  const root = OWNER_BLOCK.test(view.root.type) ? { id: view.root.id, type: "layout.stack", children: [] } : withoutOwnerBlocks(view.root);
  return { ...view, root };
}

/** The theme and composer the board uses: Matrix's defaults in safe mode or before the space loads. */
export function boardLook(space: Space | null, safe: boolean): { theme: Theme; composer: ComposerSettings } {
  if (safe || !space) return { theme: DEFAULT_THEME, composer: DEFAULT_COMPOSER };
  return { theme: space.theme, composer: space.composer };
}
