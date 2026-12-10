import { describe, expect, it } from "vitest";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { accessContext, defaultSelection, effortOption, harnessLogins, harnessOf, KEYLESS_NOTE, normalizeCatalogWire, pickerGroups, routeId, selectionForRoute } from "./catalog";

const supports = {
  rootChat: true, resume: true, cancellation: true, attachments: [], tools: [], approvals: true, userInput: false,
  worktrees: "none", resources: [], interactionModes: ["default"], permissionModes: ["supervised", "full_access"],
} as const;

const model = (id: string, displayName: string, availability: "available" | "auth_required" | "unavailable" = "available") =>
  ({ id, displayName, availability, capabilities: ["tools"], supportsVision: false, supportsToolUse: true }) as const;

const catalog = {
  revision: "plan_1",
  drivers: [],
  instances: [
    {
      id: "claude_code_default", driverKind: "claude_code", displayName: "Claude Code", connectionLabel: "Claude subscription",
      availability: "auth_required", unavailabilityReason: "authentication_required", workspaceRequirement: "none", catalogRevision: "plan_1",
      models: [], options: [], skills: [], commands: [], setupActions: [], supports,
    },
    {
      id: "opencode_default", driverKind: "opencode", displayName: "OpenCode", connectionLabel: "Own account",
      availability: "available", workspaceRequirement: "none", catalogRevision: "plan_1",
      models: [model("opencode:big-pickle", "Big Pickle"), model("opencode:iceman-free", "Iceman Free")],
      options: [{ id: "effort", label: "Effort", kind: "enum", placement: "composer", defaultValue: "high", values: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }] }],
      skills: [], commands: [], setupActions: [], supports: { ...supports, permissionModes: ["supervised"] },
      defaultSelection: { instanceId: "opencode_default", model: "opencode:big-pickle" },
    },
    {
      id: "codex_default", driverKind: "codex", displayName: "Codex", availability: "unavailable", unavailabilityReason: "not_installed",
      workspaceRequirement: "none", catalogRevision: "plan_1", models: [], options: [], skills: [], commands: [], setupActions: [], supports,
    },
    {
      id: "matrix_pi_default", driverKind: "matrix_pi", displayName: "Matrix AI", availability: "unavailable", unavailabilityReason: "runtime_not_runnable",
      workspaceRequirement: "none", catalogRevision: "plan_1", models: [], options: [], skills: [], commands: [], setupActions: [], supports,
    },
  ],
} as unknown as CanonicalProviderCatalog;

describe("pickerGroups", () => {
  it("groups runnable models by harness and connection, and keeps unavailable harnesses visible with a reason", () => {
    const groups = pickerGroups(catalog);
    expect(groups.map((group) => group.label)).toEqual(["OpenCode · Own account", "Claude · Claude subscription", "Codex", "Matrix AI"]);
    expect(groups[0]!.routes.map((route) => [route.label, route.disabled ?? false])).toEqual([["Big Pickle", false], ["Iceman Free", false]]);
    expect(groups[1]!.routes).toMatchObject([{ label: "Claude", disabled: true, note: "Sign in to use" }]);
    expect(groups[2]!.routes).toMatchObject([{ label: "Codex", disabled: true, note: "Install to use" }]);
  });

  it("locks a bound chat to its harness", () => {
    const groups = pickerGroups(catalog, { lockedInstanceId: "claude_code_default" });
    expect(groups.find((group) => group.label.startsWith("OpenCode"))!.routes.every((route) => route.disabled && route.note === "New chat")).toBe(true);
  });
});

describe("selections", () => {
  it("defaults to the first available instance's default and round-trips route ids", () => {
    const selection = defaultSelection(catalog);
    expect(selection).toEqual({ instanceId: "opencode_default", model: "opencode:big-pickle", options: [{ id: "effort", value: "high" }] });
    expect(selectionForRoute(catalog, routeId("opencode_default", "opencode:iceman-free"), selection!)).toEqual({
      instanceId: "opencode_default", model: "opencode:iceman-free", options: [{ id: "effort", value: "high" }],
    });
  });

  it("prefers a remembered selection that is still runnable", () => {
    expect(defaultSelection(catalog, { instanceId: "opencode_default", model: "opencode:iceman-free" })?.model).toBe("opencode:iceman-free");
    expect(defaultSelection(catalog, { instanceId: "codex_default", model: "gpt" })?.instanceId).toBe("opencode_default");
  });

  it("lists each harness's login on the computer, in a fixed order", () => {
    expect(harnessLogins(catalog).map((login) => [login.driverKind, login.label, login.ready])).toEqual([
      ["claude_code", "Sign in here", false],
      ["codex", "Not installed", false],
      ["opencode", "Signed in here", true],
    ]);
    expect(harnessLogins(null)).toEqual([]);
  });

  it("says a keyless harness's free models need no sign-in, in the menu and the Run on logins", () => {
    const keyless = new Set(["opencode_default"]);
    expect(pickerGroups(catalog, { keyless })[0]!.label).toBe(`OpenCode · ${KEYLESS_NOTE}`);
    expect(harnessLogins(catalog, keyless).find((login) => login.driverKind === "opencode")?.label).toBe("No sign-in needed");
  });

  it("finds the effort option and the harness mark", () => {
    expect(effortOption(catalog.instances[1]!)?.values?.map((value) => value.value)).toEqual(["low", "medium", "high"]);
    expect(harnessOf("claude_code")).toBe("claude");
    expect(harnessOf("matrix_pi")).toBe("matrix");
  });
});

// Fault: newer gateways report `localObservation.state: "not_required"` for OpenCode's free models;
// the contracts here rejected the whole catalog and the composer sat on "Loading models".
describe("normalizeCatalogWire", () => {
  const observed = (state: string) => ({
    ...catalog,
    instances: catalog.instances.map((instance) => (
      instance.id === "opencode_default" ? { ...instance, localObservation: { state, checkedAt: null, staleAfter: null } } : instance)),
  });
  const opencode = (value: unknown) => (value as { instances: { id: string; localObservation?: unknown }[] }).instances.find((instance) => instance.id === "opencode_default");

  it("drops an observation state this client doesn't know and marks the instance keyless", () => {
    const { wire, keyless } = normalizeCatalogWire(observed("not_required"));
    expect(opencode(wire)).toBeDefined();
    expect(opencode(wire)?.localObservation).toBeUndefined();
    expect(keyless).toEqual(["opencode_default"]);  });

  it("leaves known observation states alone", () => {
    const { wire, keyless } = normalizeCatalogWire(observed("present_unverified"));
    expect(opencode(wire)?.localObservation).toEqual({ state: "present_unverified", checkedAt: null, staleAfter: null });
    expect(keyless).toEqual([]);
  });

  it("passes non-catalog values through", () => {
    expect(normalizeCatalogWire(null)).toEqual({ wire: null, keyless: [] });
  });
});

describe("accessContext", () => {
  it("names the access mode when the harness can ask before commands", () => {
    expect(accessContext("supervised", true)).toEqual({ label: "Ask before commands", title: "Who approves commands" });
    expect(accessContext("full_access", true)).toEqual({ label: "Full access", title: "Who approves commands" });
  });
  it("doesn't promise approvals a harness can't ask for (OpenCode on supervised)", () => {
    const context = accessContext("supervised", false);
    expect(context.label).toBe("No approvals");
    expect(context.title).toMatch(/can't ask before commands/);
  });
  it("keeps full access as is when the harness has no approvals", () => {
    expect(accessContext("full_access", false).label).toBe("Full access");
  });
});
