import type { TeamRosterDetails } from "./TeamRoster.js";

/** The same profiles drive the roster and its ticket assignment fixture. */
export const galleryPeople = {
  user_yuhan: { avatarColor: "purple", title: "Owner", capabilities: ["Codes", "Builds apps", "Shares apps"], activity: "Working on ENG-732 · 2 agents running" },
  user_nima: { avatarColor: "teal", title: "Engineer", capabilities: ["Codes", "Builds apps"], activity: "Reviewing PR #3761" },
  user_amin: { avatarColor: "rust", title: "Design", capabilities: ["Builds apps", "Shares apps"], activity: "Shared “Launch plan” with the org" },
} satisfies NonNullable<TeamRosterDetails["people"]>;
