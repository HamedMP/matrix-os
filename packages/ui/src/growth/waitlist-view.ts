import { describeWaitlistEta, growthErrorMessage, type FreeCapacity, type WaitlistEntry } from "@matrix-os/contracts/growth";

/**
 * Pure derivation for the 81.1 card (spec 2793 R-WL-1..3), shared by every
 * surface. swarm-stub: moves to `@matrix-os/client` derivations with WS-2.
 */
export type WaitlistView =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "open" }
  | {
    kind: "join";
    headline: string;
    position: string | null;
    eta: string;
    email: string | null;
    waitlistFull: boolean;
  }
  | { kind: "joined"; position: string | null; eta: string; regionLabel: string };

const numberFormat = new Intl.NumberFormat("en-US");

export function deriveWaitlistView(input: {
  capacity: FreeCapacity | null;
  entry: WaitlistEntry | null;
  errorCode: string | null;
}): WaitlistView {
  if (input.entry) {
    return {
      kind: "joined",
      position: input.entry.position ? `#${numberFormat.format(input.entry.position)}` : null,
      eta: describeWaitlistEta(input.entry.eta, input.entry.region.label),
      regionLabel: input.entry.region.label,
    };
  }
  if (input.errorCode) return { kind: "error", message: growthErrorMessage(input.errorCode) };
  if (!input.capacity) return { kind: "loading" };
  const { capacity } = input;
  if (capacity.state === "open") return { kind: "open" };
  return {
    kind: "join",
    headline: capacity.state === "closed"
      ? `Free cloud computers aren't open in ${capacity.region.label} yet`
      : "Free cloud computers are full right now",
    position: capacity.wouldBePosition ? `You would be #${numberFormat.format(capacity.wouldBePosition)}` : null,
    eta: describeWaitlistEta(capacity.eta, capacity.region.label),
    email: capacity.accountEmail,
    waitlistFull: capacity.waitlistFull,
  };
}
