/** Join page state derivation (spec 2789 A3, frames L8.3–L8.5), shared by every renderer. */
import type { AcceptInviteResult, InviteLanding } from "@matrix-os/contracts";

export type JoinView =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "dead"; reason: "expired" | "invalid"; organizationName?: string }
  | { kind: "signed_out"; landing: Extract<InviteLanding, { state: "valid" }> }
  | { kind: "confirm"; landing: Extract<InviteLanding, { state: "valid" }>; account: { name: string; email?: string } }
  | { kind: "result"; result: AcceptInviteResult; organizationName: string };

export function deriveJoinView(input: {
  landing: InviteLanding | "loading" | "unavailable";
  signedIn: boolean | null;
  account?: { name: string; email?: string } | null;
  result?: AcceptInviteResult | null;
}): JoinView {
  if (input.landing === "loading" || input.signedIn === null) return { kind: "loading" };
  if (input.landing === "unavailable") return { kind: "unavailable" };
  if (input.landing.state === "expired") return { kind: "dead", reason: "expired", organizationName: input.landing.organizationName };
  if (input.landing.state === "invalid") return { kind: "dead", reason: "invalid" };
  if (input.result) return { kind: "result", result: input.result, organizationName: input.landing.organizationName };
  if (!input.signedIn || !input.account) return { kind: "signed_out", landing: input.landing };
  return { kind: "confirm", landing: input.landing, account: input.account };
}
