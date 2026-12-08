import type { OrganizationPayer, OrganizationPayerKind } from "@matrix-os/contracts";

/** Frame 23.6 "Who pays": derived once here, shared by every renderer. */

export interface PayerOption {
  kind: OrganizationPayerKind;
  label: string;
  description: string;
  current: boolean;
  pending: boolean;
}

export function payerOptions(payer: OrganizationPayer, input: { organizationName: string; fdeOrganizationName?: string }): PayerOption[] {
  const fdeName = input.fdeOrganizationName ?? "Your FDE organization";
  const labelFor = (kind: OrganizationPayerKind) => {
    if (payer.payer.kind === kind) return payer.payer.label;
    if (payer.pending?.kind === kind) return payer.pending.label;
    return kind === "customer" ? `${input.organizationName} pays` : `${fdeName} pays and re-bills`;
  };
  return (["customer", "fde_org"] as const).map((kind) => ({
    kind,
    label: labelFor(kind),
    description: kind === "customer"
      ? `Charges go to ${input.organizationName}'s own card and invoices.`
      : `Charges land on ${fdeName}'s invoice with a ${input.organizationName} line.`,
    current: payer.payer.kind === kind,
    pending: payer.pending?.kind === kind,
  }));
}

/** The line under "Who pays", and what the viewer can do about a waiting change. */
export function payerStatus(payer: OrganizationPayer, input: { organizationName: string; now: number }): {
  hint: string;
  pendingLine: string | null;
  canChoose: boolean;
  canDecide: boolean;
} {
  const admin = `an admin at ${input.organizationName}`;
  if (!payer.pending) {
    return {
      hint: payer.canDecide ? "Changes apply as soon as you choose." : `Changing the payer needs ${admin} to approve.`,
      pendingLine: null,
      canChoose: payer.canRequest,
      canDecide: false,
    };
  }
  const days = Math.max(1, Math.ceil((Date.parse(payer.pending.expiresAt) - input.now) / 86_400_000));
  const who = payer.pending.requestedByName ? `${payer.pending.requestedByName} asked to switch to "${payer.pending.label}".` : `Switch to "${payer.pending.label}" requested.`;
  return {
    hint: `Changing the payer needs ${admin} to approve.`,
    pendingLine: payer.canDecide
      ? `${who} Approve or deny within ${days} day${days === 1 ? "" : "s"}.`
      : `${who} Waiting for ${admin} · expires in ${days} day${days === 1 ? "" : "s"}.`,
    canChoose: false,
    canDecide: payer.canDecide,
  };
}
