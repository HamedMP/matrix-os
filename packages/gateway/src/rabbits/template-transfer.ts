import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import {
  canonicalRabbitTemplateJson, HatchDraftPayloadSchema, RABBIT_ACTION_CLASSES, RABBIT_TEMPLATE_MAX_BYTES, RabbitTemplateV1Schema, RabbitTemplateVersionSchema,
  type HatchDraftPayload, type RabbitProfile, type RabbitTemplateTrigger, type RabbitTemplateV1, type RabbitTemplateVersion,
} from "@matrix-os/contracts/rabbits";
import { redactSharedAssistantText, safePublishedText } from "../chat/safe-activity-projection.js";
import { RabbitError } from "./errors.js";

function templateHash(template: RabbitTemplateV1): string {
  const json = canonicalRabbitTemplateJson(template);
  if (Buffer.byteLength(json, "utf8") > RABBIT_TEMPLATE_MAX_BYTES) throw new RabbitError("invalid_request");
  return createHash("sha256").update(json, "utf8").digest("hex");
}

type TriggerInput<T> = T extends RabbitTemplateTrigger ? Omit<T, "enabled"> : never;

const PORTABLE_CREDENTIAL_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/i,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|(?:xox[baprs]|xapp)-[A-Za-z0-9-]{10,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/i,
  /\b(?:hooks\.slack(?:-gov)?\.com\/services\/|discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)|https?:\/\/[^/\s@]+:[^/\s@]+@/i,
  /(?:set-)?cookie\s*:|(?:client[_-]?secret|session[_-]?token|token)\s*[:=]/i,
];

function portableText(value: string, homePath: string): string {
  const redacted = redactSharedAssistantText(value);
  if (PORTABLE_CREDENTIAL_TEXT.some((pattern) => pattern.test(redacted))) throw new RabbitError("invalid_request");
  const published = safePublishedText(redacted, { homePath });
  if (!published) throw new RabbitError("invalid_request");
  return published;
}

/** Copy only portable settings. A rule can make a template more cautious, but an Allow is never transferred. */
export function exportRabbitTemplate(profile: RabbitProfile, triggers: readonly TriggerInput<RabbitTemplateTrigger>[], homePath: string): RabbitTemplateVersion {
  const approvalRules: RabbitTemplateV1["approvalRules"] = {};
  for (const action of RABBIT_ACTION_CLASSES) {
    const rule = profile.actionOverrides[action]?.rule;
    if (rule === "ask" || rule === "deny") approvalRules[action] = rule;
  }
  const identityPatterns = [profile.workIdentity?.email, profile.workIdentity?.slack]
    .filter((identity): identity is string => Boolean(identity))
    .map((identity) => new RegExp(identity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"));
  const scrub = (value: string) => portableText(
    identityPatterns.reduce((text, pattern) => text.replace(pattern, "[redacted account]"), value), homePath,
  );
  const result = RabbitTemplateV1Schema.safeParse({
    schemaVersion: 1,
    character: {
      name: scrub(profile.name), career: scrub(profile.career),
      purpose: scrub(profile.purpose ?? ""), aspirations: profile.aspirations.map(scrub),
      look: profile.look, traitChips: profile.traitChips.map(scrub), sliders: profile.sliders,
    },
    autonomyPreference: profile.autonomy === "ask_all" ? "ask_all" : "ask_risky",
    approvalRules,
    triggers: triggers.map((trigger) => ({
      kind: trigger.kind, name: scrub(trigger.name), enabled: false,
      ...(trigger.kind === "schedule" ? { schedule: trigger.schedule } : {}),
    })),
  });
  if (!result.success) throw new RabbitError("invalid_request");
  return { sha256: templateHash(result.data), template: result.data };
}

/** Verify the exact immutable version returned by the trusted Store resolver before using it. */
export function verifyRabbitTemplateVersion(value: unknown): RabbitTemplateV1 {
  const parsed = RabbitTemplateVersionSchema.safeParse(value);
  if (!parsed.success || templateHash(parsed.data.template) !== parsed.data.sha256) throw new RabbitError("invalid_request");
  return parsed.data.template;
}

/** JSON is a YAML subset. Check the bytes before parsing, and reject aliases, duplicate keys and unknown tags. */
export function parseRabbitTemplateFile(document: string): RabbitTemplateV1 {
  if (Buffer.byteLength(document, "utf8") > RABBIT_TEMPLATE_MAX_BYTES) throw new RabbitError("invalid_request");
  const parsed = parseDocument(document, { logLevel: "silent", uniqueKeys: true });
  if (parsed.errors.length || parsed.warnings.length) throw new RabbitError("invalid_request");
  let value: unknown;
  try {
    value = parsed.toJS({ maxAliasCount: 0 });
  } catch (error: unknown) {
    if (error instanceof ReferenceError || error instanceof RangeError) throw new RabbitError("invalid_request");
    throw error;
  }
  const result = RabbitTemplateV1Schema.safeParse(value);
  return result.success ? result.data : verifyRabbitTemplateVersion(value);
}

/** Owner-tuned policy and trigger settings are outside this first draft write. */
export function rabbitTemplateDraftPayload(template: RabbitTemplateV1, homePath: string): HatchDraftPayload {
  const { name, career, purpose, aspirations, look, traitChips, sliders } = template.character;
  const scrub = (value: string) => portableText(value, homePath);
  const parsed = HatchDraftPayloadSchema.safeParse({
    name: scrub(name), career: scrub(career), purpose: scrub(purpose), aspirations: aspirations.map(scrub),
    look, traitChips: traitChips.map(scrub), sliders, autonomy: template.autonomyPreference,
  });
  if (!parsed.success) throw new RabbitError("invalid_request");
  return parsed.data;
}
