import { z } from "zod/v4";
import { STUDIO_LOCAL_COMPUTER_ID, StudioComputerIdSchema } from "#studio/computer-id";
import type { ComputerNameTheme } from "#studio/computer-names";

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

// ── computers.identity.list / .set: icon and color only. These shapes are frozen: released clients parse them
// strictly, so names travel on the separate named operations below (WS-15 mixed-release review).

export const ComputerIdentityRecordSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  /** The chosen identity, or null when the owner restored the default (Auto) and the revision is kept. */
  identity: ComputerIdentityChoiceSchema.nullable(),
  /** Per-computer revision; a write names the one it read. It only grows, so a reset never reuses one. */
  revision: RevisionSchema.min(1),
});
export type ComputerIdentityRecord = z.infer<typeof ComputerIdentityRecordSchema>;

export const ComputerIdentityListInputSchema = z.strictObject({});
export const ComputerIdentityListOutputSchema = z.strictObject({
  items: z.array(ComputerIdentityRecordSchema).max(MAX_COMPUTER_IDENTITIES),
});

/**
 * Change one computer's identity, or restore its default (`identity: null`, the picker's Auto). `baseRevision` is
 * the revision read (0 when the computer has no stored identity); a stale one is the `conflict` error. A stored name
 * is left as it is.
 */
export const ComputerIdentitySetInputSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  identity: ComputerIdentityChoiceSchema.nullable(),
  baseRevision: RevisionSchema,
});
export type ComputerIdentitySetInput = z.infer<typeof ComputerIdentitySetInputSchema>;

/** The committed state: the identity (null = the default) and its revision (0 only when nothing was ever stored). */
export const ComputerIdentitySetOutputSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  identity: ComputerIdentityChoiceSchema.nullable(),
  revision: RevisionSchema,
});
export type ComputerIdentitySetOutput = z.infer<typeof ComputerIdentitySetOutputSchema>;

// ── computers.identity.named.list / .set: the same rows with the owner's name for each computer.

export const ComputerIdentityNamedRecordSchema = ComputerIdentityRecordSchema.extend({
  /** The owner's name for the computer, or null to show its default label. */
  name: ComputerIdentityNameSchema.nullable(),
});
export type ComputerIdentityNamedRecord = z.infer<typeof ComputerIdentityNamedRecordSchema>;

export const ComputerIdentityNamedListOutputSchema = z.strictObject({
  items: z.array(ComputerIdentityNamedRecordSchema).max(MAX_COMPUTER_IDENTITIES),
});

/**
 * Change a computer's icon and color (`identity`; null = Auto), its name (`name`; null = the default label), or both.
 * An omitted field is left as it is; a write must change at least one. Same revision rule as `computers.identity.set`.
 */
export const ComputerIdentityNamedSetInputSchema = z.strictObject({
  computerId: ComputerIdentityKeySchema,
  identity: ComputerIdentityChoiceSchema.nullable().optional(),
  name: ComputerIdentityNameSchema.nullable().optional(),
  baseRevision: RevisionSchema,
}).refine((input) => input.identity !== undefined || input.name !== undefined, "Change the identity, the name or both");
export type ComputerIdentityNamedSetInput = z.infer<typeof ComputerIdentityNamedSetInputSchema>;

export const ComputerIdentityNamedSetOutputSchema = ComputerIdentitySetOutputSchema.extend({
  name: ComputerIdentityNameSchema.nullable(),
});
export type ComputerIdentityNamedSetOutput = z.infer<typeof ComputerIdentityNamedSetOutputSchema>;

// ── computers.identity.theme.get / .set: the owner's theme for default computer names (Hamed 2026-12-10 16:2x),
// one row per owner; picked in Settings › Computers. Without a row it is "plants" at revision 0.

export const COMPUTER_NAME_THEME_IDS = ["plants", "places", "sky"] as const satisfies readonly ComputerNameTheme[];
export const ComputerNameThemeSchema = z.enum(COMPUTER_NAME_THEME_IDS);
export const DEFAULT_COMPUTER_NAME_THEME: ComputerNameTheme = "plants";

export const ComputerNameThemeStateSchema = z.strictObject({
  theme: ComputerNameThemeSchema,
  /** 0 until the owner first picks a theme; a write names the revision it read. */
  revision: RevisionSchema,
});
export type ComputerNameThemeState = z.infer<typeof ComputerNameThemeStateSchema>;
export const ComputerNameThemeGetInputSchema = z.strictObject({});
export const ComputerNameThemeSetInputSchema = z.strictObject({ theme: ComputerNameThemeSchema, baseRevision: RevisionSchema });
export type ComputerNameThemeSetInput = z.infer<typeof ComputerNameThemeSetInputSchema>;
