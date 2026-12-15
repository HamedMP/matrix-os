import { isReservedMatrixOsHandle } from '@matrix-os/clerk-sync';
import { z } from 'zod/v4';
import { DeveloperToolsSchema } from './developer-tools.js';

export { PRIVATE_PREVIEW_HANDLE_PATTERN } from '@matrix-os/clerk-sync';

export const CustomerVpsStatusSchema = z.enum([
  'provisioning',
  'running',
  'failed',
  'recovering',
  'resizing',
  'suspending',
  'suspended',
  'resuming',
  'deleted',
]);

export type CustomerVpsStatus = z.infer<typeof CustomerVpsStatusSchema>;

export const SafeHandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);
/** Handles that customer and account-sync paths may assign; excludes platform-reserved machine handles. */
export const CustomerHandleSchema = SafeHandleSchema.refine((handle) => !isReservedMatrixOsHandle(handle), {
  message: 'Handle is reserved',
});
export const ClerkUserIdSchema = z.string().min(3).max(256).regex(/^[A-Za-z0-9_-]+$/);
export const PublicIPv4Schema = z.ipv4().refine((ip) => {
  const parts = ip.split('.').map(Number);
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a >= 224) return false;
  return true;
}, 'publicIPv4 must be a public IPv4 address');
export const RuntimeSlotSchema = z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
export const HetznerServerTypeSchema = z.string().min(3).max(64).regex(/^[a-z0-9][a-z0-9-]*$/);
export const HetznerLocationSchema = z.enum(['fsn1', 'nbg1', 'hel1', 'ash', 'hil']);

export const ProvisionRequestSchema = z.object({
  clerkUserId: ClerkUserIdSchema,
  handle: CustomerHandleSchema,
  runtimeSlot: RuntimeSlotSchema.optional().default('primary'),
  serverType: HetznerServerTypeSchema.optional(),
  location: HetznerLocationSchema.optional(),
  developerTools: DeveloperToolsSchema.optional(),
});

export const PREVIEW_RUNTIME_SLOT_PATTERN = /^pr-[1-9][0-9]{0,9}$/;
export const PreviewRuntimeSlotSchema = z.string().regex(PREVIEW_RUNTIME_SLOT_PATTERN);
export const HostBundleVersionSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/);

export const PreviewProvisionRequestSchema = z.object({
  clerkUserId: ClerkUserIdSchema,
  handle: PreviewRuntimeSlotSchema,
  runtimeSlot: PreviewRuntimeSlotSchema,
  accessClerkUserIds: z.array(ClerkUserIdSchema).max(8).default([]),
  developerTools: DeveloperToolsSchema.optional(),
  testSnapshotId: z.uuid().optional(),
  bundleVersion: HostBundleVersionSchema.optional(),
  /** Spec 2712: where a new preview runs. An existing preview keeps its substrate. */
  substrate: z.enum(['metal', 'hetzner']).default('hetzner'),
}).strict()
  .refine((request) => !(request.substrate === 'metal' && request.testSnapshotId), {
    message: 'Test snapshots are Hetzner-only',
  })
  .refine((request) => request.handle === request.runtimeSlot, {
    message: 'Preview handle and runtime slot must match',
  })
  .refine((request) => !request.accessClerkUserIds.includes(request.clerkUserId), {
    message: 'Preview owner must not be duplicated as a collaborator',
  })
  .refine((request) => request.accessClerkUserIds.every(
    (value, index, values) => values.indexOf(value) === index,
  ), {
    message: 'Preview collaborators must be unique',
  })
  .refine((request) => !(request.testSnapshotId && request.bundleVersion), {
    message: 'Specify either a test snapshot or a bundle version',
  });

const RegisterCommonFields = {
  machineId: z.uuid(),
  imageVersion: z.string().min(1).max(128),
  bundleSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  healthy: z.boolean().optional(),
  tlsSpkiSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
};

/** Hetzner guests. `provider` is optional because already-shipped bundles never send it. */
export const HetznerRegisterRequestSchema = z.object({
  provider: z.literal('hetzner').optional(),
  ...RegisterCommonFields,
  hetznerServerId: z.number().int().positive(),
  publicIPv4: PublicIPv4Schema,
  publicIPv6: z.ipv6().optional(),
}).strict();

/**
 * Metal guests (spec 2691, ENG-520) have no provider server id or public
 * address. `serverRef` is the platform machine id rendered into host.env.
 */
export const MetalRegisterRequestSchema = z.object({
  provider: z.literal('metal'),
  ...RegisterCommonFields,
  serverRef: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
}).strict();

export const RegisterRequestSchema = z.union([HetznerRegisterRequestSchema, MetalRegisterRequestSchema]);

export const RecoverRequestSchema = z.object({
  clerkUserId: ClerkUserIdSchema,
  runtimeSlot: RuntimeSlotSchema.optional().default('primary'),
  allowEmpty: z.boolean().optional().default(false),
});

export const ResizeMachineRequestSchema = z.object({
  serverType: HetznerServerTypeSchema,
});

export const MachineIdParamSchema = z.object({
  machineId: z.uuid(),
});

export const DeployRequestSchema = z.object({
  allowRollback: z.boolean().optional(),
  version: z.string().min(1).max(128).optional(),
  channel: z.enum(['stable', 'canary', 'beta', 'dev']).optional(),
  handle: SafeHandleSchema.optional(),
}).refine((value) => !(value.version && value.channel), {
  message: 'Specify either version or channel',
}).refine((value) => !value.allowRollback || Boolean(value.handle && value.version), {
  message: 'Rollback requires a handle and an exact version',
});

export const SpeechActivationRequestSchema = z.object({
  handle: SafeHandleSchema.optional(),
  afterMachineId: z.uuid().optional(),
}).strict().refine((value) => !(value.handle && value.afterMachineId), {
  message: 'Specify either handle or continuation cursor',
});

export const PreviewRuntimeAccessActivationRequestSchema = z.object({
  ownerId: ClerkUserIdSchema,
  machineId: z.uuid(),
  runtimeSlot: PreviewRuntimeSlotSchema,
  expectedRuntimeTokenEpoch: z.number().int().min(1).max(2_147_483_647),
}).strict();

export type ProvisionRequest = z.infer<typeof ProvisionRequestSchema>;
export type PreviewProvisionInput = z.input<typeof PreviewProvisionRequestSchema>;
export type PreviewProvisionRequest = z.output<typeof PreviewProvisionRequestSchema>;
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type RecoverRequest = z.infer<typeof RecoverRequestSchema>;
export type ResizeMachineRequest = z.infer<typeof ResizeMachineRequestSchema>;
export type DeployRequest = z.infer<typeof DeployRequestSchema>;
export type SpeechActivationRequest = z.infer<typeof SpeechActivationRequestSchema>;
export type PreviewRuntimeAccessActivationRequest = z.infer<typeof PreviewRuntimeAccessActivationRequestSchema>;
