import { z } from "zod/v4";
import { DEFAULT_VOICE_PERSONA, VoicePersonaIdSchema, VoiceTurnModeSchema } from "./voice-session.js";

/** Settings · Voice (Figma 24.5). Owner config; written through the gateway with If-Match. */
export const VOICE_PREFERENCES_VERSION = 1 as const;

export const VoiceStopAfterSilenceSchema = z.union([z.literal(10_000), z.literal(30_000), z.literal(60_000), z.literal(120_000), z.null()]);
const LanguageSchema = z.union([z.literal("auto"), z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/)]);

const TalkSchema = z.object({
  turnMode: VoiceTurnModeSchema,
  interruptBySpeaking: z.boolean(),
}).strict();
const VoiceSchema = z.object({
  persona: VoicePersonaIdSchema,
  speed: z.number().min(0.8).max(1.5),
  captions: z.boolean(),
}).strict();
const DictationSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["auto", "hold", "toggle"]),
}).strict();
const SpeechSchema = z.object({
  engine: z.enum(["on_device", "cloud"]),
  modelId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).nullable(),
  language: LanguageSchema,
}).strict();
const MicrophoneSchema = z.object({
  deviceId: z.string().max(256).nullable(),
  stopAfterSilenceMs: VoiceStopAfterSilenceSchema,
}).strict();
const PrivacySchema = z.object({
  keepAudioOnComputer: z.boolean(),
  saveTranscripts: z.boolean(),
}).strict();

export const VoicePreferencesSchema = z.object({
  version: z.literal(VOICE_PREFERENCES_VERSION),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  talk: TalkSchema,
  voice: VoiceSchema,
  dictation: DictationSchema,
  speech: SpeechSchema,
  microphone: MicrophoneSchema,
  privacy: PrivacySchema,
}).strict();
export type VoicePreferences = z.infer<typeof VoicePreferencesSchema>;

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = Object.freeze({
  version: VOICE_PREFERENCES_VERSION,
  revision: 0,
  talk: { turnMode: "hands_free", interruptBySpeaking: true },
  voice: { persona: DEFAULT_VOICE_PERSONA, speed: 1, captions: true },
  dictation: { enabled: true, mode: "auto" },
  speech: { engine: "cloud", modelId: null, language: "auto" },
  microphone: { deviceId: null, stopAfterSilenceMs: 30_000 },
  privacy: { keepAudioOnComputer: false, saveTranscripts: true },
}) as VoicePreferences;

/** A patch names only what changes; every section is partial and strict. */
export const VoicePreferencesPatchSchema = z.object({
  talk: TalkSchema.partial().strict().optional(),
  voice: VoiceSchema.partial().strict().optional(),
  dictation: DictationSchema.partial().strict().optional(),
  speech: SpeechSchema.partial().strict().optional(),
  microphone: MicrophoneSchema.partial().strict().optional(),
  privacy: PrivacySchema.partial().strict().optional(),
}).strict();
export type VoicePreferencesPatch = z.infer<typeof VoicePreferencesPatchSchema>;

const SECTIONS = ["talk", "voice", "dictation", "speech", "microphone", "privacy"] as const;

/** Applies a patch section by section; the result still passes the full schema. */
export function applyVoicePreferencesPatch(current: VoicePreferences, patch: VoicePreferencesPatch): VoicePreferences {
  const next = { ...current } as Record<string, unknown>;
  for (const section of SECTIONS) {
    const change = patch[section];
    if (change) next[section] = { ...current[section], ...change };
  }
  return VoicePreferencesSchema.parse(next);
}

/**
 * Reads a stored document leniently: unknown future fields are kept aside, both
 * top-level sections and keys inside known sections (forward compatibility); known
 * fields that are invalid fall back to their defaults one by one.
 */
export function readStoredVoicePreferences(raw: unknown): {
  preferences: VoicePreferences;
  unknown: Record<string, unknown>;
  unknownInSections: Partial<Record<(typeof SECTIONS)[number], Record<string, unknown>>>;
} {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const unknown: Record<string, unknown> = {};
  const unknownInSections: Partial<Record<(typeof SECTIONS)[number], Record<string, unknown>>> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!["version", "revision", ...SECTIONS].includes(key)) unknown[key] = value;
  }
  const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).safeParse(record.revision);
  const preferences = { ...DEFAULT_VOICE_PREFERENCES, revision: revision.success ? revision.data : 0 } as Record<string, unknown>;
  for (const section of SECTIONS) {
    const value = record[section];
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const shape = VoicePreferencesSchema.shape[section].shape as Record<string, z.ZodType>;
    const kept: Record<string, unknown> = { ...DEFAULT_VOICE_PREFERENCES[section] };
    const extra: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      const schema = shape[key];
      if (!schema) extra[key] = field;
      else if (schema.safeParse(field).success) kept[key] = field;
    }
    preferences[section] = kept;
    if (Object.keys(extra).length > 0) unknownInSections[section] = extra;
  }
  return { preferences: VoicePreferencesSchema.parse(preferences), unknown, unknownInSections };
}
