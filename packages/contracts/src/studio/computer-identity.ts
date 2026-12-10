import { z } from "zod/v4";
import { STUDIO_LOCAL_COMPUTER_ID, StudioComputerIdSchema } from "#studio/computer-id";

/**
 * Computer identity (Figma section 89 `3431:237035`): each computer's mark is an emoji or icon on a tile in one of 8
 * colors. The owner can change it (Icon and color picker `3433:237374`); unchanged computers keep the deterministic
 * default the UI derives from the id. One platform row per owner and computer, read by every Studio host.
 */
export const COMPUTER_IDENTITY_COLORS = ["violet", "brown", "pink", "yellow", "cyan", "lime", "fuchsia", "slate"] as const;
export const COMPUTER_IDENTITY_EMOJI = [
  "🐇", "🦊", "🐙", "🦉", "🐝", "🐢", "🦋",
  "🐳", "🦩", "🐧", "🦔", "🐸", "🌵", "🍄",
  "🪐", "⚡", "🔥", "🌊", "🍋", "🍉", "🎲",
  "🚀", "🌙", "🧊",
] as const;
export const COMPUTER_IDENTITY_ICONS = [
  "cloud", "laptop", "server", "monitor", "cpu", "hard-drive", "box", "globe",
  "rabbit", "brain", "zap", "flame", "house", "building-2", "package", "terminal",
] as const;

/** Rows per owner: every computer Studio can list (STUDIO_MAX_COMPUTERS 85) plus paired nodes and devices. */
export const MAX_COMPUTER_IDENTITIES = 128;

const NODE_KEY = /^node:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEVICE_KEY = /^device:[a-z0-9][a-z0-9-]{7,63}$/;

/**
 * Which computer an identity belongs to: a Studio computer id (`computer:<slot>`, `ssh:<name>`), a paired compute
 * node (`node:<uuid>`), or This computer on one device (`device:<id>`). The shared `local` id is refused: it names a
 * different machine on every device.
 */
export const ComputerIdentityKeySchema = z.string().max(72).refine((value) =>
  NODE_KEY.test(value) || DEVICE_KEY.test(value)
  || (value !== STUDIO_LOCAL_COMPUTER_ID && StudioComputerIdSchema.safeParse(value).success), "Invalid computer identity key");

export const ComputerIdentityColorSchema = z.enum(COMPUTER_IDENTITY_COLORS);
export const ComputerIdentityEmojiSchema = z.enum(COMPUTER_IDENTITY_EMOJI);
export const ComputerIdentityIconSchema = z.enum(COMPUTER_IDENTITY_ICONS);

/** A chosen identity: a color and exactly one glyph, an emoji or an icon. */
export const ComputerIdentityChoiceSchema = z.union([
  z.strictObject({ color: ComputerIdentityColorSchema, emoji: ComputerIdentityEmojiSchema }),
  z.strictObject({ color: ComputerIdentityColorSchema, icon: ComputerIdentityIconSchema }),
]);
export type ComputerIdentityChoice = z.infer<typeof ComputerIdentityChoiceSchema>;

const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A computer's display name (Hamed 2026-12-10: any computer renames, incl. this one): trimmed, 1-64 characters, no control characters. */
export const COMPUTER_NAME_MAX = 64;
export const ComputerIdentityNameSchema = z.string().trim().min(1).max(COMPUTER_NAME_MAX).regex(/^[^\p{Cc}]+$/u, "No control characters");

export const ComputerIdentityRecordSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  /** The chosen identity, or null when the owner restored the default (Auto) and the revision is kept. */
  identity: ComputerIdentityChoiceSchema.nullable(),
  /** The owner's name for the computer, or null to show its default label. */
  name: ComputerIdentityNameSchema.nullable(),
  /** Per-computer revision; a write names the one it read. It only grows, so a reset never reuses one. */
  revision: RevisionSchema.min(1),
});
export type ComputerIdentityRecord = z.infer<typeof ComputerIdentityRecordSchema>;

export const ComputerIdentityListInputSchema = z.strictObject({});
export const ComputerIdentityListOutputSchema = z.strictObject({
  items: z.array(ComputerIdentityRecordSchema).max(MAX_COMPUTER_IDENTITIES),
});

/**
 * Change one computer's icon and color (`identity`; null = the picker's Auto), its name (`name`; null = the default
 * label), or both. An omitted field is left as it is; a write must change at least one. `baseRevision` is the revision
 * read (0 when the computer has nothing stored); a stale one is the `conflict` error.
 */
export const ComputerIdentitySetInputSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  identity: ComputerIdentityChoiceSchema.nullable().optional(),
  name: ComputerIdentityNameSchema.nullable().optional(),
  baseRevision: RevisionSchema,
}).refine((input) => input.identity !== undefined || input.name !== undefined, "Change the identity, the name or both");
export type ComputerIdentitySetInput = z.infer<typeof ComputerIdentitySetInputSchema>;

/** The committed state: identity and name (null = the defaults) and the revision (0 only when nothing was ever stored). */
export const ComputerIdentitySetOutputSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  identity: ComputerIdentityChoiceSchema.nullable(),
  name: ComputerIdentityNameSchema.nullable(),
  revision: RevisionSchema,
});
export type ComputerIdentitySetOutput = z.infer<typeof ComputerIdentitySetOutputSchema>;
