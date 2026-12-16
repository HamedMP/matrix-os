/**
 * Shapes the host layer draws (spec 2797 → Protected core, composer states in
 * `design/system/SysComposer`). The compose client (C3) produces them; until
 * then the surface drives them locally.
 */
import type { AppOsRiskyScope } from "@matrix-os/contracts/app-os";
import type { OwnerBlockCapability } from "@matrix-os/contracts/blackboard";

/** Where a compose turn is, as the composer shows it. Typing and rest follow from the field. */
export type ComposerPhase =
  | { kind: "idle" }
  | { kind: "listening" }
  | { kind: "thinking"; note: string; steps?: readonly string[]; step?: number }
  | { kind: "done"; note: string }
  | { kind: "error"; message: string };

/** The composer's model picker. Auto picks the owner's default route. */
export const COMPOSER_MODELS = [
  { id: "auto", label: "Auto", hint: "picks for you" },
  { id: "fast", label: "Fast", hint: "quick edits" },
  { id: "deep", label: "Deep", hint: "big builds" },
] as const;
export type ComposerModel = (typeof COMPOSER_MODELS)[number]["id"];

/** A `compose.ask` question: one question, a few answers. Drawn by the host, never by a view. */
export interface ComposeAsk {
  questionId: string;
  text: string;
  options: readonly string[];
}

/** A trust prompt: only the host draws the buttons that answer it. */
export type TrustRequest =
  | { kind: "permission"; id: string; view: string; scope: AppOsRiskyScope }
  /** An owner-made block asks for bridge powers beyond props, theme and emit. */
  | { kind: "grant"; id: string; block: string; capabilities: readonly OwnerBlockCapability[] }
  /** The owner is about to publish: what becomes public, and where. */
  | {
      kind: "publish";
      id: string;
      title: string;
      destination: "page" | "gallery";
      sources: readonly string[];
      sample: readonly string[];
      risky: readonly AppOsRiskyScope[];
    }
  /** The owner is about to install a gallery item: what it may do, before it is installed. */
  | {
      kind: "import";
      id: string;
      name: string;
      what: "view" | "space" | "block";
      risky: readonly AppOsRiskyScope[];
      apps: readonly string[];
      capabilities: readonly OwnerBlockCapability[];
    }
  | { kind: "command"; id: string; actor: string; command: string; where?: string; /** False hides "Approve for this chat". */ allowChat?: boolean }
  | {
      kind: "decision";
      id: string;
      title: string;
      detail?: string;
      options: ReadonlyArray<{ id: string; label: string; source?: string }>;
    };

export type TrustAnswer =
  | { kind: "permission"; decision: "approve" | "deny" }
  | { kind: "grant"; decision: "approve" | "deny" }
  | { kind: "publish"; decision: "approve" | "deny" }
  | { kind: "import"; decision: "approve" | "deny" }
  | { kind: "command"; decision: "approve" | "approve-chat" | "deny" }
  | { kind: "decision"; optionId: string }
  | { kind: "decision"; ask: true };

/** Starter spaces offered on the empty board (spec → Decisions, empty first board). */
export const STARTER_SPACES = [
  { id: "desktop", label: "Desktop" },
  { id: "canvas", label: "Canvas" },
  { id: "daybook", label: "Daybook" },
  { id: "orbit", label: "Orbit" },
] as const;
export type StarterSpaceId = (typeof STARTER_SPACES)[number]["id"];

/** Apps suggested on the empty board (spec → Apps worth suggesting first); each is a gallery spec. */
export const SUGGESTED_APPS = [
  { id: "notes", label: "Notes" },
  { id: "tasks", label: "Tasks" },
  { id: "inbox", label: "Inbox" },
  { id: "agent-board", label: "Agent board" },
  { id: "money", label: "Money" },
] as const;
export type SuggestedAppId = (typeof SUGGESTED_APPS)[number]["id"];
