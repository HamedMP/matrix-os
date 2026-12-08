/**
 * One share dialog for every app (spec 2789 R-20, frame L9.1). Pure derivation
 * of the audience list from the existing share state, so Web Desktop, Web
 * Canvas and Electron Desktop render the same rows.
 *
 * Creator-hosted apps (Principle VII): the org row is on or off and its level is
 * derived from readiness (Can use when `ready`, View only when `blocked`), never
 * chosen; "Add people" is hidden (decision Q15); the public link is a read-only
 * copy and is off by default.
 */
import type { PageMode } from "./share-model.js";

export type OrgLevel = "Can use" | "View only" | null;

export interface ShareAudienceInput {
  pageMode: PageMode;
  siteUrl: string | null;
  orgShared: boolean;
  /** Collaborative readiness of the current build, when known. */
  readiness: "ready" | "blocked" | null;
  hasOrganization: boolean;
  loading: boolean;
  loadFailed: boolean;
  allowNewSharing: boolean;
}

export interface ShareAudience {
  orgRow: { visible: boolean; on: boolean; level: OrgLevel; subtitle: string };
  publicRow: { on: boolean; togglable: boolean; subtitle: string };
  /** A legacy invite-only or one-time-link page: managed under Access settings. */
  legacyPrivate: boolean;
  copyUrl: string | null;
  /** Shown instead of rows while nothing is known yet; never "Shared" over an empty state. */
  status: "loading" | "failed" | "ready";
}

export function orgLevelFor(orgShared: boolean, readiness: ShareAudienceInput["readiness"]): OrgLevel {
  if (!orgShared || readiness === null) return null;
  return readiness === "ready" ? "Can use" : "View only";
}

export function deriveShareAudience(input: ShareAudienceInput): ShareAudience {
  const level = orgLevelFor(input.orgShared, input.readiness);
  const publicOn = input.pageMode === "public";
  return {
    orgRow: {
      visible: input.hasOrganization,
      on: input.orgShared,
      level,
      subtitle: input.orgShared ? "Anyone in the org can find and open it" : "Only you can open it",
    },
    publicRow: {
      on: publicOn,
      // A stop-only app (Matrix default app) can turn the link off, never on.
      togglable: publicOn || (input.allowNewSharing && input.pageMode === "none"),
      subtitle: publicOn && input.siteUrl ? input.siteUrl : "Off. Anyone with the link could open a read-only copy.",
    },
    legacyPrivate: input.pageMode === "private_email" || input.pageMode === "private_link",
    copyUrl: publicOn ? input.siteUrl : null,
    status: input.loading ? "loading" : input.loadFailed ? "failed" : "ready",
  };
}
