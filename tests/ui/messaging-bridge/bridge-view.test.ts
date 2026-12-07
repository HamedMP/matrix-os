import { describe, expect, it } from "vitest";
import {
  chatAccountLabel,
  deriveChatAppsSection,
  linkFailureMessage,
  needsUnofficialWarning,
} from "../../../packages/ui/src/messaging/bridge-view";
import { readyWithAccounts, status } from "./fixtures";

describe("chat apps section state", () => {
  it("prefers loading, then error, then availability", () => {
    expect(deriveChatAppsSection({ status: null, loading: true, error: null })).toEqual({ kind: "loading" });
    expect(deriveChatAppsSection({ status: readyWithAccounts(), loading: false, error: "Try again." })).toEqual({ kind: "error", message: "Try again." });
    expect(deriveChatAppsSection({ status: status({ availability: "not_enabled", networks: [] }), loading: false, error: null }).kind).toBe("not_enabled");
    expect(deriveChatAppsSection({ status: status({ availability: "unavailable", networks: [] }), loading: false, error: null }).kind).toBe("unavailable");
  });

  it("builds one row per offered network with its account states and action", () => {
    const state = deriveChatAppsSection({ status: readyWithAccounts(), loading: false, error: null });
    if (state.kind !== "ready") throw new Error(`expected ready, got ${state.kind}`);
    expect(state.hasAccounts).toBe(true);
    expect(state.rows.map((row) => [row.label, row.action, row.accounts.map((a) => [a.label, a.stateLabel])])).toEqual([
      ["WhatsApp", null, [["+46 70 000 0000", "Connected"]]],
      ["Telegram", "reconnect", [["Telegram account", "Needs reconnecting"]]],
      ["LinkedIn", "connect", []],
    ]);
  });

  it("omits networks the owner is not offered and keeps contract order", () => {
    const state = deriveChatAppsSection({
      status: status({ availability: "ready", networks: [{ network: "linkedin", accounts: [] }, { network: "whatsapp", accounts: [] }] }),
      loading: false,
      error: null,
    });
    if (state.kind !== "ready") throw new Error("expected ready");
    expect(state.rows.map((row) => row.network)).toEqual(["whatsapp", "linkedin"]);
    expect(state.hasAccounts).toBe(false);
  });
});

describe("labels and copy", () => {
  it("labels accounts by display name, falling back to the network", () => {
    expect(chatAccountLabel("linkedin", { accountId: "li", displayName: "Grace Hopper", state: "connected" })).toBe("Grace Hopper");
    expect(chatAccountLabel("linkedin", { accountId: "li", displayName: "  ", state: "connected" })).toBe("LinkedIn account");
  });

  it("warns before unofficial WhatsApp and LinkedIn links only", () => {
    expect([needsUnofficialWarning("whatsapp"), needsUnofficialWarning("linkedin"), needsUnofficialWarning("telegram")]).toEqual([true, true, false]);
  });

  it("has a plain retry message for every failure reason", () => {
    for (const reason of ["expired", "rejected", "bridge_unavailable", "unknown"] as const) {
      expect(linkFailureMessage(reason)).toMatch(/try again/i);
    }
    expect(linkFailureMessage("expired")).not.toBe(linkFailureMessage("rejected"));
  });
});
