import { z } from 'zod/v4';
import { ClerkUserIdSchema, CustomerHandleSchema, RuntimeSlotSchema } from '../customer-vps-schema.js';
import { DEFAULT_DEVELOPER_TOOLS, DeveloperToolsSchema, type DeveloperToolId } from '../developer-tools.js';

/**
 * What a metal build is (spec 2691 owner runtimes, spec 2712 PR previews):
 * tiers, VM shapes, preview limits, provisioner results and input schemas.
 * Split from metal-provisioner.ts, which re-exports the public names.
 */

export type MetalTier = 'free' | 'paid';

/**
 * Free VM limits from the metal design. Paid sizing on metal is not decided;
 * an upgraded owner keeps their VM and changes policy through hostd instead of
 * being provisioned again, so paid uses the same create shape for now.
 */
export const METAL_VM_SHAPES = {
  // 40 GiB thin disk: the golden (~17 GB) plus Browser (~1 GB, needs 2 GiB free)
  // and owner data. Must not exceed hostd's FREE_DISK_GIB
  // (packages/hostd/src/vm-lifecycle.ts), which refuses larger free creates.
  free: { bootMiB: 2048, maxMiB: 8192, diskGiB: 40 },
  paid: { bootMiB: 2048, maxMiB: 8192, diskGiB: 20 },
  // A `preview-vps` PR preview (spec 2712): the 4 GiB of the Hetzner cx23 it
  // replaces, room to grow for builds, and a disk that holds golden plus two
  // unpacked releases (ENG-615). Created as hostd tier `paid`, whose limits fit.
  preview: { bootMiB: 4096, maxMiB: 12288, diskGiB: 60 },
  // A Studio v2 Builder (spec 2792 LC-3, Hamed 2026-12-08): the catalog's 32 GB
  // and 240 GB (billing-catalog.ts STUDIO_V2_METAL_SHAPES). It boots with 8 GiB
  // and hot-plugs up to its 32 GiB ceiling, which hostd reserves in full, so
  // placement asks for the whole ceiling. Created as hostd tier `paid`.
  builder: { bootMiB: 8192, maxMiB: 32768, diskGiB: 240 },
} as const;

/** The hostd tier each shape is created with; hostd's `free` tier pins the free shape. */
export const HOSTD_TIER = { free: 'free', paid: 'paid', preview: 'paid', builder: 'paid' } as const;

/** Paid plan shapes a caller may name; every other paid build keeps the `paid` shape. */
export const METAL_PLAN_SHAPES = ['builder'] as const;
export type MetalPlanShape = (typeof METAL_PLAN_SHAPES)[number];

/**
 * `user_machines.failure_code` of an owner who paid for a Builder and is in
 * line for metal capacity (metal-paid-builder.ts). The row is `failed`, holds
 * the owner's slot and has no VM; a first-time place in line has no host yet,
 * so it is recorded without the metal substrate (which requires a host).
 */
export const BUILDER_WAITING_FAILURE_CODE = 'metal_capacity_waiting';

export function isWaitingForBuilderCapacity(machine: { status: string; failureCode: string | null }): boolean {
  return machine.status === 'failed' && machine.failureCode === BUILDER_WAITING_FAILURE_CODE;
}

/** Whether metal can build one more VM of a shape right now. A read: it reserves nothing. */
export type MetalCapacityPeek = 'available' | 'busy' | 'unavailable';

/** Active metal previews allowed platform-wide (spec 2712). */
export const METAL_PREVIEW_MAX_ACTIVE = 8;
/** Memory a host keeps for free users after reserving a preview's ceiling. */
export const METAL_PREVIEW_HEADROOM_RESERVE_MIB = 131_072;
export const PREVIEW_HANDLE = /^pr-[1-9][0-9]{0,9}$/;

/**
 * Developer tools preinstalled per tier when the caller names none. Free
 * runtimes always preinstall only Claude Code and Codex (the free plan selects
 * no tools); OpenCode and Pi stay installable from the Terminal + menu. Paid
 * uses the owner's plan-step choice, else the default set.
 */
export const METAL_DEVELOPER_TOOLS: Record<MetalTier, readonly DeveloperToolId[]> = {
  free: ['codex', 'claude-code'],
  paid: DEFAULT_DEVELOPER_TOOLS,
};

export type MetalProvisionResult = { machineId: string }
  | { error: 'busy' | 'unavailable' | 'throttled' | 'retry_exhausted' | 'support_required' };

/** `free_owner`: the preview owner holds a free entitlement, so a preview could be counted as free. */
export type MetalPreviewProvisionResult = { machineId: string }
  | { error: 'busy' | 'unavailable' | 'throttled' | 'retry_exhausted' | 'free_owner' | 'owner_limit' };

export const PreviewInputSchema = z.object({
  clerkUserId: ClerkUserIdSchema,
  handle: z.string().regex(PREVIEW_HANDLE),
  accessClerkUserIds: z.array(ClerkUserIdSchema).max(8),
  /** The owner's preview limit across substrates (CustomerVpsConfig.previewProvisioningLimit). */
  ownerPreviewLimit: z.number().int().min(1).max(1000),
}).strict();

export const ProvisionInputSchema = z.object({
  clerkUserId: ClerkUserIdSchema,
  handle: CustomerHandleSchema,
  tier: z.enum(['free', 'paid']),
  runtimeSlot: RuntimeSlotSchema.optional().default('primary'),
  /** A paid owner's plan-step choice (canonicalized like the Hetzner path). Ignored for free. */
  developerTools: DeveloperToolsSchema.optional(),
  /** A paid plan's VM shape (Builder). Refused for free, whose shape hostd pins. */
  shape: z.enum(METAL_PLAN_SHAPES).optional(),
}).refine((input) => input.shape === undefined || input.tier === 'paid');
