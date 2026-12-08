"use client";

// First-touch source for a new Matrix account (ENG-159).
//
// matrix-os.com runs PostHog only after marketing consent, so a visitor who
// declined is first seen on app.matrix-os.com with our own site as referrer.
// The site forwards the landing page's campaign tags and the referring domain
// (`mx_ref`) on its links to the app; this module keeps the first one it sees
// and hands it to Clerk at sign-up, so the server-side sign-up event can carry
// a source even when the browser blocks analytics.

const CAMPAIGN_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "rdt_cid",
  "ref", // ws16 referral code (spec 2793 R-ATT-1); validated by the platform
] as const;

export type FirstTouch = Partial<Record<(typeof CAMPAIGN_KEYS)[number], string>> & {
  referring_domain?: string;
  landing_path?: string;
};

const STORAGE_KEY = "matrix_first_touch_v1";
const FORWARDED_REFERRER_PARAM = "mx_ref";
const MAX_VALUE_LENGTH = 256;
const MAX_PATH_LENGTH = 512;
const MAX_HOSTNAME_LENGTH = 253;
// Lowercase DNS labels joined by dots, with a dot somewhere: no paths, ports,
// credentials or schemes can pass.
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const OWN_DOMAIN = "matrix-os.com";

function clean(value: unknown, maxLength = MAX_VALUE_LENGTH): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function externalDomain(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_HOSTNAME_LENGTH) return undefined;
  const host = value.trim().toLowerCase();
  if (!HOSTNAME.test(host)) return undefined;
  if (host === OWN_DOMAIN || host.endsWith(`.${OWN_DOMAIN}`)) return undefined;
  if (typeof window !== "undefined" && host === window.location.hostname) return undefined;
  return host;
}

function referrerDomain(referrer: string): string | undefined {
  if (!referrer) return undefined;
  try {
    return externalDomain(new URL(referrer).hostname);
  } catch (err: unknown) {
    if (err instanceof TypeError) return undefined;
    throw err;
  }
}

function sanitize(source: Record<string, unknown>): FirstTouch {
  const touch: FirstTouch = {};
  for (const key of CAMPAIGN_KEYS) {
    const value = clean(source[key]);
    if (value) touch[key] = value;
  }
  const domain = externalDomain(source.referring_domain);
  if (domain) touch.referring_domain = domain;
  const path = clean(source.landing_path, MAX_PATH_LENGTH);
  if (path?.startsWith("/")) touch.landing_path = path;
  return touch;
}

function readStored(): FirstTouch | undefined {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return sanitize(parsed as Record<string, unknown>);
  } catch (err: unknown) {
    console.warn("[attribution] Failed to read first touch:", err instanceof Error ? err.name : typeof err);
    return undefined;
  }
}

function hasCampaign(url: URL): boolean {
  return CAMPAIGN_KEYS.some((key) => url.searchParams.has(key)) || url.searchParams.has(FORWARDED_REFERRER_PARAM);
}

// A signed-out visitor is sent to /sign-in with the page they asked for in
// `redirect_url`; that page and its campaign tags are where this visit really
// landed. Only a same-origin return address counts, so another site cannot
// plant a source.
function landingUrl(): URL {
  const current = new URL(window.location.href);
  if (hasCampaign(current)) return current;
  const returnAddress = current.searchParams.get("redirect_url");
  if (!returnAddress) return current;
  try {
    const target = new URL(returnAddress, current.origin);
    return target.origin === current.origin ? target : current;
  } catch (err: unknown) {
    if (err instanceof TypeError) return current;
    throw err;
  }
}

function fromCurrentVisit(): FirstTouch {
  const url = landingUrl();
  const source: Record<string, unknown> = { landing_path: url.pathname };
  for (const key of CAMPAIGN_KEYS) source[key] = url.searchParams.get(key);
  source.referring_domain =
    externalDomain(url.searchParams.get(FORWARDED_REFERRER_PARAM)) ?? referrerDomain(document.referrer);
  return sanitize(source);
}

/** The visitor's first known touch: stored from an earlier visit, or taken from this one and stored. */
export function captureFirstTouch(): FirstTouch {
  if (typeof window === "undefined") return {};
  const stored = readStored();
  if (stored) return stored;
  const touch = fromCurrentVisit();
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(touch));
  } catch (err: unknown) {
    console.warn("[attribution] Failed to store first touch:", err instanceof Error ? err.name : typeof err);
  }
  return touch;
}

/** Clerk `unsafeMetadata` for a new account; the sign-up webhook copies it onto matrix_user_signed_up. */
export function firstTouchSignUpMetadata(): { first_touch: FirstTouch } {
  return { first_touch: captureFirstTouch() };
}
