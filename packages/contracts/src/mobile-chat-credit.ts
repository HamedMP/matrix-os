/**
 * M5.10 Out of credit (`3223:7086`) on phones: a Matrix AI turn refused for
 * credit keeps the message and names the ways forward. Never a raw provider error.
 * "Add credit" is billing (Phase 3) and is not offered here yet.
 */
export type CreditOutCode = "insufficient_credit" | "budget_exceeded";

export function isCreditOut(code: string | undefined): code is CreditOutCode {
  return code === "insufficient_credit" || code === "budget_exceeded";
}

export interface CreditOutAction {
  kind: "account" | "choose";
  /** The route's instance id for "account"; "choose" otherwise. */
  id: string;
  label: string;
}

const TITLE: Record<CreditOutCode, string> = {
  insufficient_credit: "Matrix AI credit is used up",
  budget_exceeded: "Your monthly AI budget is reached",
};

// Two of the person's own accounts at most, so the card stays one glance.
const ACCOUNT_ACTIONS = 2;

/** The card: what happened, that the message is kept, and the person's own accounts first. */
export function creditOutView(code: CreditOutCode, accounts: readonly { id: string; label: string }[]) {
  const actions: CreditOutAction[] = [
    ...accounts.slice(0, ACCOUNT_ACTIONS).map((account) => ({ kind: "account" as const, id: account.id, label: `Use my ${account.label} account` })),
    { kind: "choose", id: "choose", label: "Choose another model" },
  ];
  return { title: TITLE[code], body: "Message saved · nothing charged without asking.", actions };
}

interface CatalogInstance {
  id: string;
  driverKind: string;
  displayName: string;
  availability: string;
  connectionState?: string;
  defaultSelection?: unknown;
}

// Matrix's own routes are funded by Matrix AI credit, so they cannot be the way around it.
const MATRIX_FUNDED_DRIVERS = new Set(["kernel", "matrix_pi", "matrix_bot"]);

/**
 * The person's own accounts that can take the message now: ready, not funded
 * by Matrix AI (no funding state), with a default model, and not the route that was refused.
 */
export function creditOutAccounts(instances: readonly CatalogInstance[], refusedInstanceId: string | undefined) {
  return instances
    .filter((instance) => instance.availability === "available" && instance.connectionState === undefined
      && instance.defaultSelection !== undefined && !MATRIX_FUNDED_DRIVERS.has(instance.driverKind) && instance.id !== refusedInstanceId)
    .map((instance) => ({ id: instance.id, label: instance.displayName }));
}
