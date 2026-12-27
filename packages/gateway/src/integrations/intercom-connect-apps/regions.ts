import { z } from "zod/v4";

export const intercomRegions = {
  US: { label: "United States", consentOrigin: "https://app.intercom.com", apiOrigin: "https://api.intercom.io" },
  EU: { label: "Europe", consentOrigin: "https://app.eu.intercom.com", apiOrigin: "https://api.eu.intercom.io" },
  AU: { label: "Australia", consentOrigin: "https://app.au.intercom.com", apiOrigin: "https://api.au.intercom.io" },
} as const;
export const IntercomRegionSchema = z.enum(["US", "EU", "AU"]);
export const IntercomWorkspaceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/);
export const IntercomSubjectSchema = z.string().regex(/^(?:US|EU|AU):[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/);

export function intercomRegionFor(subject: string | undefined) {
  if (subject === undefined || !IntercomSubjectSchema.safeParse(subject).success) return undefined;
  return IntercomRegionSchema.parse(subject.slice(0, 2));
}
