// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { SharedBrowserAction } from "@matrix-os/contracts";
import { BROWSER_RISK_RULES_VERSION, classifyBrowserRisk, extractTargetFacts } from "../../packages/gateway/src/shared-browser/risk-rules.js";

/**
 * Section 84 answers §2: a deterministic rule table over the DOM the broker holds at the effect boundary.
 * Each case is a target in `risk-fixtures/pages.html`, read by the same `extractTargetFacts` the CDP
 * driver runs in the page. Classes are checked highest first; a missing read gives `unknown`, never lower.
 */
beforeAll(() => {
  document.documentElement.innerHTML = readFileSync(join(__dirname, "shared-browser/risk-fixtures/pages.html"), "utf8");
});

function facts(name: string) {
  const element = document.querySelector(`[data-case="${name}"]`);
  if (!element) throw new Error(`no fixture ${name}`);
  return extractTargetFacts(element);
}

const click = { action: "click", observationId: "o", ref: "e1" } as SharedBrowserAction;
const type = { action: "type", observationId: "o", ref: "e1", text: "value" } as SharedBrowserAction;

describe(`browser risk rules v${BROWSER_RISK_RULES_VERSION}`, () => {
  it.each([
    ["type", "password", "credentials"],
    ["type", "otp", "credentials"],
    ["type", "card", "credentials"],
    ["click", "sign-in", "sign_in"],
    ["click", "place-order", "purchase"],
    ["click", "file", "upload"],
    ["click", "delete", "delete"],
    ["click", "cancel-sub", "delete"],
    ["click", "send", "send"],
    ["click", "save", "submit"],
    ["click", "download-link", "download"],
    ["click", "link", null],
    ["click", "menu", null],
    ["type", "search", null],
    ["type", "name", null],
  ] as const)("%s on %s → %s", (verb, name, expected) => {
    expect(classifyBrowserRisk(verb === "click" ? click : type, facts(name)).riskClass).toBe(expected);
  });

  it("reads the amount and currency for a purchase only when the page shows both", () => {
    expect(classifyBrowserRisk(click, facts("pay"))).toEqual({ riskClass: "purchase", amountMinor: 41230, currency: "USD" });
    expect(classifyBrowserRisk(click, facts("place-order"))).toEqual({ riskClass: "purchase" });
  });

  it("classifies the download action and leaves reading and navigation alone", () => {
    expect(classifyBrowserRisk({ action: "download", observationId: "o", ref: "e1", documentId: "d1" } as SharedBrowserAction, null).riskClass).toBe("download");
    for (const action of [{ action: "snapshot" }, { action: "navigate", url: "https://example.com" }, { action: "tabs" }] as SharedBrowserAction[]) {
      expect(classifyBrowserRisk(action, null).riskClass).toBeNull();
    }
  });

  it("asks as unknown when it can't read the target of an effectful action", () => {
    expect(classifyBrowserRisk(click, null).riskClass).toBe("unknown");
    expect(classifyBrowserRisk(type, null).riskClass).toBe("unknown");
  });
});
