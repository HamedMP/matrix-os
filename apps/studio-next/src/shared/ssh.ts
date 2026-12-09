import { z } from "zod/v4";

/** IPC for the SSH add flow (Figma 3a.2-3a.5). Validated in the preload and again in main. */
export const SSH_CHANNELS = {
  probe: "studio:ssh-probe",
  install: "studio:ssh-install",
  cancel: "studio:ssh-cancel",
  configHosts: "studio:ssh-config-hosts",
  progress: "studio:ssh-progress",
} as const;

export const SshRequestIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

export const StudioSshTargetSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/),
  host: z.string().max(255).regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252}[A-Za-z0-9])?$|^\[[0-9a-fA-F:]+\]$/),
  user: z.string().regex(/^[a-z_][a-z0-9_.-]{0,31}$/i),
  port: z.number().int().min(1).max(65_535),
  signIn: z.enum(["agent", "key", "password"]),
  keyPath: z.string().min(3).max(512).regex(/^(?:~\/|\/)[A-Za-z0-9._/-]+$/).refine((path) => !path.split("/").includes("..")).optional(),
  password: z.string().min(1).max(1024).optional(),
}).refine((target) => target.signIn !== "key" || target.keyPath !== undefined)
  .refine((target) => target.signIn !== "password" || target.password !== undefined);

export const SshProbeRequestSchema = z.strictObject({ requestId: SshRequestIdSchema, target: StudioSshTargetSchema });
export const SshInstallRequestSchema = SshProbeRequestSchema;
export const SshCancelRequestSchema = z.strictObject({ requestId: SshRequestIdSchema });

const Reach = z.union([
  z.strictObject({ ok: z.literal(true), ms: z.number().int().min(0).max(120_000), hostKey: z.string().max(128), tofu: z.boolean() }),
  z.strictObject({ ok: z.literal(false), address: z.string().max(64).nullable(), timeoutS: z.number().int().min(1).max(120) }),
]);
const Auth = z.union([
  z.strictObject({ ok: z.literal(true), method: z.string().max(32), keyType: z.string().max(32) }),
  z.strictObject({ ok: z.literal(false), tried: z.string().max(200) }),
]);
const System = z.strictObject({
  os: z.string().max(32), arch: z.string().max(32), distro: z.string().max(64),
  freeBytes: z.number().int().min(0), tools: z.array(z.string().max(32)).max(16), root: z.boolean(),
});
export const SshProbeResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), result: z.strictObject({ reach: Reach, auth: Auth.optional(), system: System.optional() }) }),
  z.strictObject({ ok: z.literal(false), message: z.string().max(200) }),
]);
export const SshInstallResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), message: z.string().max(200) }),
]);
export const SshProgressSchema = z.strictObject({
  requestId: SshRequestIdSchema,
  progress: z.strictObject({ pct: z.number().min(0).max(100), label: z.string().max(120), log: z.array(z.string().max(300)).max(40) }),
});
export const SshConfigHostsResponseSchema = z.array(z.strictObject({ name: z.string().max(128), address: z.string().max(300) })).max(200);
