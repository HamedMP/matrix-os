import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { CanonicalProviderCatalog, ChatDefaults, ChatDefaultSelection } from "@matrix-os/contracts";
import {
  NEW_CHAT_DEFAULT_UNAVAILABLE, PROJECT_DEFAULT_UNAVAILABLE, resolveNewChatSelection,
} from "../../../packages/ui/src/chat/resolve-new-chat-selection.js";
import { canonicalComposerSelectionIsRunnable } from "../../../packages/ui/src/canonical-composer-selection.js";
import { chatDefaultsCatalog as catalog, opusDefault as opus, solDefault as sol, sonnetDefault as sonnet } from "./chat-defaults-fixtures.js";

function defaults(newChat: ChatDefaultSelection | null, projects: Record<string, ChatDefaultSelection> = {}): ChatDefaults {
  return { revision: 3, newChat,
    projects: Object.fromEntries(Object.entries(projects).map(([id, selection]) => [id, { selection, source: "setting" as const }])) };
}

describe("resolveNewChatSelection", () => {
  // Fault: a draft in a project ignores the project's default and starts from the owner's or the device's choice.
  it("starts a project draft from the project's default before the owner's and the device's", () => {
    const result = resolveNewChatSelection({ catalog: catalog(), defaults: defaults(sol, { proj_a: opus }), projectId: "proj_a", deviceLast: sonnet });
    expect(result).toEqual({ source: "project",
      selection: { instanceId: "claude_fixture", model: "claude-opus-5", options: [{ id: "effort", value: "high" }], interactionMode: "plan", permissionMode: "full_access" } });
  });

  // Fault: the owner's New chats default is skipped for project drafts without their own default, or used outside a project.
  it("uses the owner's New chats default for a draft outside a project or in a project without a default", () => {
    for (const projectId of [null, undefined, "proj_b"]) {
      const result = resolveNewChatSelection({ catalog: catalog(), defaults: defaults(sol, { proj_a: opus }), projectId, deviceLast: sonnet });
      expect(result.source).toBe("new-chat");
      expect(result.selection?.instanceId).toBe("codex_fixture");
      expect(result.skipped).toBeUndefined();
    }
  });

  // Fault: a default the catalog cannot run right now is still selected, so the first send fails.
  it("skips a project default the catalog cannot run and says why", () => {
    const current = catalog(value => { value.instances[1]!.models[0]!.availability = "unavailable"; });
    const result = resolveNewChatSelection({ catalog: current, defaults: defaults(sol, { proj_a: opus }), projectId: "proj_a", deviceLast: null });
    expect(result.source).toBe("new-chat");
    expect(result.skipped).toEqual({ source: "project", reason: PROJECT_DEFAULT_UNAVAILABLE });
  });

  it("falls back to this device's last choice when the owner's default cannot run", () => {
    const current = catalog(value => { value.instances[0]!.availability = "unavailable"; });
    const result = resolveNewChatSelection({ catalog: current, defaults: defaults(sol), projectId: null, deviceLast: sonnet });
    expect(result.source).toBe("device");
    expect(result.selection).toEqual({ instanceId: "claude_fixture", model: "claude-sonnet-5", options: [{ id: "effort", value: "low" }],
      interactionMode: "default", permissionMode: "supervised" });
    expect(result.skipped).toEqual({ source: "new-chat", reason: NEW_CHAT_DEFAULT_UNAVAILABLE });
  });

  // Fault: with nothing usable the resolver invents a selection instead of leaving the host's first-runnable fallback.
  it("returns no selection when no default and no device choice can run", () => {
    expect(resolveNewChatSelection({ catalog: catalog(), defaults: null, projectId: "proj_a", deviceLast: null }))
      .toEqual({ selection: null, source: null });
    const current = catalog(value => { for (const instance of value.instances) instance.availability = "unavailable"; });
    expect(resolveNewChatSelection({ catalog: current, defaults: defaults(sol, { proj_a: opus }), projectId: "proj_a", deviceLast: sonnet }))
      .toEqual({ selection: null, source: null, skipped: { source: "project", reason: PROJECT_DEFAULT_UNAVAILABLE } });
  });

  // Fault: a default naming a mode, option or route the harness does not offer reaches the composer.
  it.each<[string, (value: CanonicalProviderCatalog) => void, ChatDefaultSelection]>([
    ["missing harness", () => undefined, { ...opus, instanceId: "gone_fixture" }],
    ["missing model", () => undefined, { ...opus, model: "claude-gone" }],
    ["unsupported interaction mode", () => undefined, { ...opus, interactionMode: "autopilot" }],
    ["unsupported permission mode", () => undefined, { ...opus, permissionMode: "yolo" }],
    ["unknown option", () => undefined, { ...opus, options: [{ id: "verbosity", value: "high" }] }],
    ["invalid option value", () => undefined, { ...opus, options: [{ id: "effort", value: "max" }] }],
    ["harness without root Chat", value => { value.instances[1]!.supports.rootChat = false; }, opus],
    ["legacy Matrix SDK provider", value => { value.instances[1]!.id = "kernel_matrix_included"; value.instances[1]!.driverKind = "kernel"; },
      { ...opus, instanceId: "kernel_matrix_included" }],
  ])("skips a default with a %s", (_name, edit, selection) => {
    const result = resolveNewChatSelection({ catalog: catalog(edit), defaults: defaults(selection), projectId: null, deviceLast: sol });
    expect(result.source).toBe("device");
    expect(result.skipped).toEqual({ source: "new-chat", reason: NEW_CHAT_DEFAULT_UNAVAILABLE });
  });

  // Fault: a project id that names an Object.prototype member reads an inherited value as a project default.
  it("reads only the owner's own project entries", () => {
    const result = resolveNewChatSelection({ catalog: catalog(), defaults: defaults(sol), projectId: "constructor", deviceLast: null });
    expect(result.source).toBe("new-chat");
    expect(result.skipped).toBeUndefined();
  });

  const selectionArbitrary = fc.record({
    instanceId: fc.constantFrom("codex_fixture", "claude_fixture", "gone_fixture"),
    model: fc.constantFrom("gpt-5.6-sol", "claude-opus-5", "claude-sonnet-5", "claude-gone"),
    options: fc.option(fc.array(fc.record({ id: fc.constantFrom("effort", "verbosity"), value: fc.constantFrom<string | boolean>("low", "high", "max", true) }), { maxLength: 2 }), { nil: undefined }),
    interactionMode: fc.option(fc.constantFrom("default", "plan", "autopilot"), { nil: undefined }),
    permissionMode: fc.option(fc.constantFrom("supervised", "full_access", "yolo"), { nil: undefined }),
  }, { requiredKeys: ["instanceId", "model"] });
  const catalogEdits = fc.record({
    codexAvailable: fc.boolean(), claudeAvailable: fc.boolean(), opusAvailable: fc.boolean(), claudeRootChat: fc.boolean(),
  });

  // Fault: some combination of catalog health and stored defaults yields a selection the composer cannot send, skips
  // a runnable higher-priority candidate, or changes the inputs it was given.
  it("only ever returns a runnable selection from the first runnable candidate, without changing its inputs", () => {
    fc.assert(fc.property(catalogEdits, fc.option(selectionArbitrary, { nil: null }), fc.option(selectionArbitrary, { nil: null }),
      fc.option(selectionArbitrary, { nil: null }), fc.constantFrom("proj_a", "proj_b", null),
      (edits, newChat, project, deviceLast, projectId) => {
        const current = catalog((value) => {
          value.instances[0]!.availability = edits.codexAvailable ? "available" : "unavailable";
          value.instances[1]!.availability = edits.claudeAvailable ? "available" : "unavailable";
          value.instances[1]!.models[0]!.availability = edits.opusAvailable ? "available" : "unavailable";
          value.instances[1]!.supports.rootChat = edits.claudeRootChat;
        });
        const owner = defaults(newChat, project ? { proj_a: project } : {});
        const before = JSON.stringify([current, owner, deviceLast]);
        const result = resolveNewChatSelection({ catalog: current, defaults: owner, projectId, deviceLast });
        expect(JSON.stringify([current, owner, deviceLast])).toBe(before);
        const candidates = ([["project", projectId === "proj_a" ? project : null], ["new-chat", newChat], ["device", deviceLast]] as const)
          .filter(([, value]) => value !== null);
        const first = candidates.find(([source]) => source === result.source);
        if (result.selection === null) {
          expect(result.source).toBeNull();
        } else {
          expect(canonicalComposerSelectionIsRunnable(current, result.selection)).toBe(true);
          expect(first).toBeDefined();
          expect(result.selection.instanceId).toBe(first![1]!.instanceId);
          expect(result.selection.model).toBe(first![1]!.model);
        }
        // Every candidate before the chosen one was skipped; the first skipped owner default is the one reported.
        const chosenIndex = result.source ? candidates.findIndex(([source]) => source === result.source) : candidates.length;
        for (const [, skipped] of candidates.slice(0, chosenIndex)) {
          expect(resolveNewChatSelection({ catalog: current, defaults: null, projectId: null, deviceLast: skipped }).selection).toBeNull();
        }
        const skippedDefault = candidates.slice(0, chosenIndex).find(([source]) => source !== "device");
        expect(result.skipped?.source).toBe(skippedDefault?.[0]);
      }), { numRuns: 300 });
  });
});
