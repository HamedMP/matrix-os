/**
 * Settings as a view, with a protected part (spec 2797 → Protected core;
 * Decisions → Settings is a view with a protected part). Account, security,
 * billing, AI providers and keys, and recovery are always drawn by the host
 * from the shell's own Settings sections. The rest of Settings is the
 * owner's `kind: os` Settings view, which they can reshape.
 *
 * A view node cannot stand in for a protected section: when the Settings
 * view is drawn, any node that names one (by its id or its words) is left
 * out with everything inside it, so a reshaped or forked Settings view can
 * never draw a sign-in, key or payment screen of its own.
 */
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";

export const PROTECTED_SETTINGS = [
  { id: "account", label: "Account" },
  { id: "security", label: "Security" },
  { id: "billing", label: "Billing" },
  { id: "agents-providers", label: "AI providers and keys" },
  { id: "recovery", label: "Recovery" },
] as const;
export type ProtectedSettingId = (typeof PROTECTED_SETTINGS)[number]["id"];

const PROTECTED_WORDS = /\b(accounts?|security|billing|payments?|cards?|plans?|subscriptions?|providers?|api[ _-]?keys?|keys|tokens?|passwords?|sign[ _-]?in|sign[ _-]?out|sessions?|recovery|safe[ _-]?mode)\b/i;
const COPY_KEYS = ["label", "title", "text", "caption", "summary", "placeholder"];

/** True when a node names a protected section, so it could pass for one. */
export function imitatesProtectedSetting(node: ViewNode): boolean {
  if (PROTECTED_WORDS.test(node.id.slice(2).replace(/_/g, " "))) return true;
  return COPY_KEYS.some((key) => {
    const text = node.props?.[key];
    return typeof text === "string" && PROTECTED_WORDS.test(text);
  });
}

function prune(node: ViewNode, refused: string[]): ViewNode | null {
  if (imitatesProtectedSetting(node)) {
    refused.push(node.id);
    return null;
  }
  if (!node.children) return node;
  const children = node.children.flatMap((child) => {
    const kept = prune(child, refused);
    return kept ? [kept] : [];
  });
  return children.length === node.children.length && children.every((child, index) => child === node.children![index]) ? node : { ...node, children };
}

/** The Settings view as the host draws it, and the ids of the nodes it left out. */
export function settingsViewForDrawing(view: BlackboardView): { view: BlackboardView | null; refused: string[] } {
  const refused: string[] = [];
  const root = prune(view.root, refused);
  return { view: root ? (root === view.root ? view : { ...view, root }) : null, refused };
}
