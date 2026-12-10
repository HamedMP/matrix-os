import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import type { CanonicalProviderChoice } from "../../canonical-provider-choice.js";

/** Gallery-only catalog for the Studio model picker board (Claude, OpenCode, Pi ready; Codex needs sign-in). */
const support = {
  rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
  worktrees: "optional", resources: ["file"], interactionModes: ["default"], permissionModes: ["supervised"],
} as const;
const choiceBase = {
  interactionMode: "default", interactionModes: ["default"], permissionMode: "supervised", permissionModes: ["supervised"],
  options: [], selectedOptions: [], supportsFileAttachments: true,
} as const;
const model = (id: string, displayName: string) => ({ id, displayName, availability: "available" as const, capabilities: [], supportsVision: false, supportsToolUse: true });
const instance = (id: string, driverKind: string, displayName: string, models: ReturnType<typeof model>[], extra: Record<string, unknown> = {}) => ({
  id, driverKind, displayName, availability: "available", workspaceRequirement: "project_optional", catalogRevision: "gallery",
  models, options: [], skills: [], commands: [], setupActions: [], supports: support, ...extra,
});

const claude = [model("opus-5", "Opus 5"), model("sonnet-5", "Sonnet 5"), model("haiku-4.5", "Haiku 4.5")];
const opencode = [model("big-pickle", "Big Pickle"), model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash")];
const pi = [model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash")];

const catalog = {
  revision: "gallery",
  drivers: [
    { kind: "claude", displayName: "Claude", adapterVersion: "1", capabilityClass: "coding_agent" },
    { kind: "codex", displayName: "Codex", adapterVersion: "1", capabilityClass: "coding_agent" },
    { kind: "opencode", displayName: "OpenCode", adapterVersion: "1", capabilityClass: "coding_agent" },
    { kind: "pi", displayName: "Pi", adapterVersion: "1", capabilityClass: "coding_agent" },
  ],
  instances: [
    instance("claude_default", "claude", "Claude", claude),
    instance("codex_default", "codex", "Codex", [], { availability: "auth_required", unavailabilityReason: "authentication_required",
      setupActions: [{ id: "connect", kind: "open_settings", label: "Connect Codex" }] }),
    instance("opencode_default", "opencode", "OpenCode", opencode),
    instance("pi_default", "pi", "Pi", pi),
  ],
} as unknown as CanonicalProviderCatalog;

const choices = [
  ...claude.map((m) => ({ ...choiceBase, instanceId: "claude_default", driverKind: "claude", harnessLabel: "Claude", modelId: m.id, modelLabel: m.displayName })),
  ...opencode.map((m) => ({ ...choiceBase, instanceId: "opencode_default", driverKind: "opencode", harnessLabel: "OpenCode", modelId: m.id, modelLabel: m.displayName })),
  ...pi.map((m) => ({ ...choiceBase, instanceId: "pi_default", driverKind: "pi", harnessLabel: "Pi", modelId: m.id, modelLabel: m.displayName })),
] as unknown as CanonicalProviderChoice[];

export const STUDIO_PICKER_FIXTURE = { catalog, choices };
