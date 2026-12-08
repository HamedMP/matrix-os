/**
 * Gmail access state for Connect apps, C3 and Chat (spec 2793 R-GM-2,
 * R-GM-4; Figma 81.14). Pilot owners can always connect. Everyone else can
 * connect only while `gmail-public-access` is on and the platform's grant
 * counter still has room (it fails closed at 90, below Google's 100-user cap
 * for unverified apps); otherwise they see "Gmail is in limited beta", never
 * an OAuth error. The verified line shows only when platform config says
 * Google's restricted-scope verification is approved.
 */
export interface GmailAccessInput {
  pilot: boolean;
  publicAccess: boolean;
  grantAvailable: boolean;
  verified: boolean;
}

export interface GmailAccessView {
  state: "connect" | "limited_beta";
  verifiedLine: boolean;
}

export const GMAIL_GRANT_CAP = 90;

export function deriveGmailAccess(input: GmailAccessInput): GmailAccessView {
  const open = input.pilot || (input.publicAccess && input.grantAvailable);
  return { state: open ? "connect" : "limited_beta", verifiedLine: input.verified === true };
}
