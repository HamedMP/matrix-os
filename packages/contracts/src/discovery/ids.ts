import { z } from "zod/v4";

/**
 * Discover ids are a short kind prefix plus 26 lowercase base32 characters
 * (128 random bits). They are never derived from names, emails or titles.
 */
export const DISCOVERY_ID_PREFIXES = {
  programme: "dpg",
  participant: "dpt",
  interview: "div",
  invitation: "dinv",
  session: "dss",
  finding: "dfn",
  idea: "did",
  job: "djb",
  nameReveal: "dnr",
  questionnaire: "dqn",
  questionnaireResponse: "dqr",
  questionnaireInvitation: "dqi",
} as const;

export type DiscoveryIdKind = keyof typeof DISCOVERY_ID_PREFIXES;

const ID_BODY = "[a-z2-7]{26}";

export function discoveryIdPattern(kind: DiscoveryIdKind): RegExp {
  return new RegExp(`^${DISCOVERY_ID_PREFIXES[kind]}_${ID_BODY}$`);
}

export function discoveryIdSchema(kind: DiscoveryIdKind) {
  return z.string().regex(discoveryIdPattern(kind), `invalid ${kind} id`);
}

export const ProgrammeIdSchema = discoveryIdSchema("programme");
export const ParticipantIdSchema = discoveryIdSchema("participant");
export const InterviewIdSchema = discoveryIdSchema("interview");
export const InvitationIdSchema = discoveryIdSchema("invitation");
export const SessionIdSchema = discoveryIdSchema("session");
export const FindingIdSchema = discoveryIdSchema("finding");
export const IdeaIdSchema = discoveryIdSchema("idea");
export const NameRevealIdSchema = discoveryIdSchema("nameReveal");

export type ProgrammeId = z.infer<typeof ProgrammeIdSchema>;
