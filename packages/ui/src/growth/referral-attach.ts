const FIRST_TOUCH_KEY = "matrix_first_touch_v1";
const ATTACHED_KEY = "matrix_referral_attached_v1";

/**
 * After sign-up, attaches the `ref` kept in first touch once (R-ATT-1, R-REF-1).
 * Storage failures (sandboxed or private windows) skip silently with a log;
 * the platform rejects a stale or invalid code.
 */
export async function attachReferralFromFirstTouch(client: { attachReferral(input: { code: string }): Promise<unknown> }): Promise<void> {
  if (typeof window === "undefined") return;
  let code: string | undefined;
  try {
    if (window.localStorage.getItem(ATTACHED_KEY)) return;
    const raw = window.localStorage.getItem(FIRST_TOUCH_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const ref = parsed && typeof parsed === "object" ? (parsed as { ref?: unknown }).ref : undefined;
    code = typeof ref === "string" && /^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$/.test(ref) ? ref : undefined;
  } catch (error: unknown) {
    console.warn("[growth] first touch unreadable", error instanceof Error ? error.name : "unknown");
    return;
  }
  if (!code) return;
  await client.attachReferral({ code });
  try {
    window.localStorage.setItem(ATTACHED_KEY, "1");
  } catch (error: unknown) {
    console.warn("[growth] referral attach not remembered", error instanceof Error ? error.name : "unknown");
  }
}
