import type { SharedBrowserAction } from "@matrix-os/contracts";
import type { BrowserRiskClass } from "@matrix-os/contracts/browser-runs";

/** Bump when a rule changes; the gate records which table judged a step. */
export const BROWSER_RISK_RULES_VERSION = 1;

/** What the broker reads about an action's target at the effect boundary (from the page, never the model). */
export interface TargetFacts {
  tag: string;
  inputType: string | null;
  autocomplete: string[];
  /** Visible label, value or aria-label, lowercase, at most 200 characters. */
  label: string;
  /** Submits its form: a submit input/button, or a button with no type inside a form. */
  isSubmit: boolean;
  isLink: boolean;
  hasDownload: boolean;
  isFileInput: boolean;
  form: null | {
    hasPassword: boolean;
    hasCardField: boolean;
    hasCompose: boolean;
    /** The form's text, lowercase, at most 500 characters (for an amount). */
    text: string;
  };
}

/**
 * Reads the facts the rules need from a DOM element. Self-contained (DOM APIs only, no closures), so the
 * CDP driver can run its source in the page; the tests run the same function in jsdom.
 */
export function extractTargetFacts(element: Element): TargetFacts {
  const lower = (value: string | null | undefined, max: number) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, max);
  const tag = element.tagName.toLowerCase();
  const typeAttr = element.getAttribute("type");
  const inputType = tag === "input" ? lower(typeAttr || "text", 32) : null;
  const autocomplete = lower(element.getAttribute("autocomplete"), 120).split(" ").filter(Boolean);
  const label = lower([element.textContent, (element as HTMLInputElement).value, element.getAttribute("aria-label")].filter(Boolean).join(" "), 200);
  const form = (element as HTMLInputElement).form ?? element.closest("form");
  const isButton = tag === "button";
  const isSubmit = Boolean(form) && ((isButton && (!typeAttr || typeAttr.toLowerCase() === "submit")) || (tag === "input" && (inputType === "submit" || inputType === "image")));
  let formFacts: TargetFacts["form"] = null;
  if (form) {
    const fields = Array.from(form.querySelectorAll("input, textarea"));
    const tokens = (field: Element) => lower(field.getAttribute("autocomplete"), 120).split(" ");
    formFacts = {
      hasPassword: fields.some((field) => lower(field.getAttribute("type"), 32) === "password" || tokens(field).some((token) => token === "current-password" || token === "new-password")),
      hasCardField: fields.some((field) => tokens(field).some((token) => token.startsWith("cc-"))),
      hasCompose: fields.some((field) => field.tagName.toLowerCase() === "textarea" || /^(message|comment|body|reply|post|content)$/.test(lower(field.getAttribute("name"), 40))),
      text: lower(form.textContent, 500),
    };
  }
  return {
    tag, inputType, autocomplete, label, isSubmit,
    isLink: tag === "a" && element.hasAttribute("href"),
    hasDownload: element.hasAttribute("download"),
    isFileInput: tag === "input" && inputType === "file",
    form: formFacts,
  };
}

export interface RiskVerdict {
  riskClass: BrowserRiskClass | null;
  amountMinor?: number;
  currency?: string;
}

const EFFECTFUL = new Set(["click", "type", "select"]);
const CURRENCY: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP" };
const SIGN_IN = /\b(sign in|log in|login|sign-in|log-in)\b/;
const PURCHASE = /\b(pay|buy|place order|book|confirm purchase|checkout|check out)\b/;
const DELETE = /\b(delete|remove|cancel subscription|close account)\b/;
const SEND = /\b(send|post|publish|reply)\b/;

function amountIn(text: string): { amountMinor: number; currency: string } | null {
  const match = /([$€£])\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{2}))?/.exec(text);
  if (!match) return null;
  const major = Number(match[2]!.replace(/,/g, ""));
  if (!Number.isSafeInteger(major)) return null;
  return { amountMinor: major * 100 + Number(match[3] ?? "0"), currency: CURRENCY[match[1]!]! };
}

function isCredentialField(facts: TargetFacts): boolean {
  return facts.inputType === "password"
    || facts.autocomplete.some((token) => token === "current-password" || token === "new-password" || token === "one-time-code" || token.startsWith("cc-"));
}

/**
 * Section 84 answers §2, checked highest first: credentials, sign_in, upload, purchase, delete, send,
 * submit, download, then unknown. (Permission prompts are browser UI, not page DOM; the driver reports
 * those separately.) A missing read of an effectful action's target is `unknown`, never a lower class.
 */
export function classifyBrowserRisk(action: SharedBrowserAction, facts: TargetFacts | null): RiskVerdict {
  if (action.action === "download") return { riskClass: "download" };
  if (!EFFECTFUL.has(action.action)) return { riskClass: null };
  if (!facts) return { riskClass: "unknown" };
  if (action.action === "type") return { riskClass: isCredentialField(facts) ? "credentials" : null };
  if (action.action === "select") return { riskClass: null };
  // click
  if (facts.isFileInput) return { riskClass: "upload" };
  const form = facts.form;
  if (facts.isSubmit && form?.hasPassword) return { riskClass: "sign_in" };
  if (SIGN_IN.test(facts.label) && form?.hasPassword) return { riskClass: "sign_in" };
  if ((facts.isSubmit && form?.hasCardField) || PURCHASE.test(facts.label)) {
    const amount = amountIn(facts.label) ?? (form ? amountIn(form.text) : null);
    return amount ? { riskClass: "purchase", ...amount } : { riskClass: "purchase" };
  }
  if (DELETE.test(facts.label)) return { riskClass: "delete" };
  if ((facts.isSubmit && form?.hasCompose) || (SEND.test(facts.label) && (facts.isSubmit || facts.tag === "button"))) return { riskClass: "send" };
  if (facts.isSubmit) return { riskClass: "submit" };
  if (facts.isLink && facts.hasDownload) return { riskClass: "download" };
  return { riskClass: null };
}
