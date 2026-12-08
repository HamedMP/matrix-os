/**
 * Provision wizard state (spec 2789 R-43, frames 23.3 and 23.4): Template, Computers,
 * Region and plan, Review. Pure, so Web and Electron share every rule.
 */
import { FLEET_MAX_COMPUTERS, FLEET_MIN_COMPUTERS, type FleetQuote, type FleetTemplate } from "@matrix-os/contracts";

export const WIZARD_STEPS = [
  { id: "template", label: "Template" },
  { id: "computers", label: "Computers" },
  { id: "region", label: "Region and plan" },
  { id: "review", label: "Review" },
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number]["id"];

export interface WizardState {
  step: WizardStep;
  templateId: string | null;
  count: number;
  assign: "directory" | "shared";
  region: FleetQuote["region"];
  plan: FleetQuote["plan"];
}

export const INITIAL_WIZARD: WizardState = { step: "template", templateId: null, count: 24, assign: "directory", region: "region_fsn1", plan: "matrix_starter" };

export function clampCount(value: number): number {
  if (!Number.isFinite(value)) return FLEET_MIN_COMPUTERS;
  return Math.min(FLEET_MAX_COMPUTERS, Math.max(FLEET_MIN_COMPUTERS, Math.round(value)));
}

/** Whether Next is allowed on the current step; Review also needs a live quote for these exact inputs. */
export function canAdvance(state: WizardState, quote: FleetQuote | null, now: number): boolean {
  if (state.step === "template") return state.templateId !== null;
  if (state.step === "computers") return state.count >= FLEET_MIN_COMPUTERS && state.count <= FLEET_MAX_COMPUTERS;
  if (state.step === "region") return quoteMatches(state, quote, now);
  return quoteMatches(state, quote, now);
}

export function quoteMatches(state: WizardState, quote: FleetQuote | null, now: number): boolean {
  return Boolean(quote && quote.count === state.count && quote.region === state.region && quote.plan === state.plan && Date.parse(quote.expiresAt) > now);
}

export function nextStep(step: WizardStep): WizardStep {
  const index = WIZARD_STEPS.findIndex((entry) => entry.id === step);
  return WIZARD_STEPS[Math.min(index + 1, WIZARD_STEPS.length - 1)]!.id;
}

export function previousStep(step: WizardStep): WizardStep {
  const index = WIZARD_STEPS.findIndex((entry) => entry.id === step);
  return WIZARD_STEPS[Math.max(index - 1, 0)]!.id;
}

export function usd(amount: number): string {
  return `$${amount.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function templateSummary(template: FleetTemplate): Array<{ label: string; items: string[] }> {
  const policies = [
    ...(template.body.policies.askBeforeCommands ? ["Ask before commands"] : []),
    ...(template.body.policies.noExternalSharing ? ["No external sharing"] : []),
    `${usd(template.body.policies.aiBudgetPerPersonUsd)} AI budget per person`,
  ];
  return [
    { label: "Apps", items: template.body.apps },
    { label: "Integrations", items: template.body.integrations },
    { label: "Agents", items: template.body.agents },
    { label: "Policies", items: policies },
    { label: "Skills", items: template.body.skills },
  ];
}

export function etaCopy(minutes: number, count: number): string {
  return `About ${minutes} minute${minutes === 1 ? "" : "s"} to create ${count} computer${count === 1 ? "" : "s"}`;
}

/** A sensible first template: email and files, Claude, ask before commands, $40 AI budget per person. */
export const STARTER_TEMPLATE: FleetTemplate["body"] = {
  apps: ["mail", "files"], agents: ["claude"], skills: [], integrations: [],
  policies: { askBeforeCommands: true, noExternalSharing: true, aiBudgetPerPersonUsd: 40 },
};

