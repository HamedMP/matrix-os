import { Brain, NotebookPen } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { registerRailItem, registerSidebarPane, registerStudioCommand } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { registerSettingsPage, settingsPages, type SettingsPage } from "../settings/registry.js";
import { BrainStudioSidebar } from "./BrainStudioSidebar.js";
import { BRAIN_CAPTURE_SHORTCUT } from "./capture-request.js";

/** Brain's own flag; the Studio host hides every entry whose flag resolves off (R7). */
export const BRAIN_STUDIO_FLAG = "studio_v2_brain";
export const BRAIN_BUILTIN_PATH = "__brain__";

type BuiltinRef = Extract<StudioTabRef, { kind: "builtin" }>;

export function brainAskTabRef(computerId: string): BuiltinRef {
  return { kind: "builtin", computerId, path: BRAIN_BUILTIN_PATH, params: { view: "ask" } };
}

/** Hosts deliver a fresh ref for each invocation of the same stable tab. */
export function brainAskRequest(ref: StudioTabRef | null | undefined): BuiltinRef | undefined {
  if (ref?.kind === "builtin" && ref.path === BRAIN_BUILTIN_PATH && ref.params?.view === "ask") return ref;
  return undefined;
}

export interface BrainStudioOptions {
  /** The computer whose `~/brain` opens; the local computer until the host passes the active one. */
  computerId?: () => string;
}

/**
 * Mounts Brain's rail item, sidebar and commands. Hosts register the tab surface and open it through
 * the shared Studio host. Returns one function that removes the Brain entries.
 */
export function registerBrainStudio(host: StudioHost, options: BrainStudioOptions = {}): () => void {
  const computerId = options.computerId ?? (() => STUDIO_LOCAL_COMPUTER_ID);
  const open = (view?: "capture") => host.openTab(
    { kind: "builtin", computerId: computerId(), path: BRAIN_BUILTIN_PATH, ...(view ? { params: { view } } : {}) },
    { title: "Brain", focus: true },
  );
  const undo = [
    registerRailItem({ id: "brain", label: "Brain", icon: Brain, flag: BRAIN_STUDIO_FLAG, onSelect: () => open() }),
    registerSidebarPane({ id: "brain", railId: "brain", title: "Brain", flag: BRAIN_STUDIO_FLAG, component: BrainStudioSidebar }),
    registerStudioCommand({
      id: "brain.open", title: "Open Brain", group: "Brain", icon: Brain, flag: BRAIN_STUDIO_FLAG,
      keywords: ["notes", "vault", "second brain", "search"], run: () => open(),
    }),
    registerStudioCommand({
      id: "brain.capture", title: "Capture to Brain", group: "Brain", icon: NotebookPen, flag: BRAIN_STUDIO_FLAG,
      shortcut: BRAIN_CAPTURE_SHORTCUT, keywords: ["capture", "quick note", "remember"], run: () => open("capture"),
    }),
  ];
  return () => { for (const remove of undo.reverse()) remove(); };
}

/**
 * Settings → Brain (spec S-4/S-5, WS-15 registry). The page entry is shared; each host supplies the
 * panel bound to its own Brain client. Registering twice (HMR, two host entry points) is a no-op.
 */
export function registerBrainSettingsPage(load: SettingsPage["load"]): () => void {
  if (settingsPages.get("brain")) return () => undefined;
  return registerSettingsPage({
    id: "brain", group: "ai", order: 40, label: "Brain", icon: Brain, flag: BRAIN_STUDIO_FLAG,
    keywords: ["memory", "notes", "pause", "privacy", "learning"],
    load,
  });
}
