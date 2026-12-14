import { z } from "zod";

import { ComputerId, SessionId } from "./ids.ts";
import { SessionChildKind, StartedAt } from "./agents.ts";
import { ComputerIcon, LibraryColor } from "./library.ts";

const Text = (max: number) => z.string().max(max);
const AbsolutePath = z
  .string()
  .max(4096)
  .refine((value) => value.startsWith("/") && !value.includes("\0"));

export const SshTarget = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^(?:[A-Za-z0-9._-]{1,64}@)?[A-Za-z0-9._:-]{1,190}$/)
  .refine((value) => !value.startsWith("-"));
export type SshTarget = z.infer<typeof SshTarget>;

export const SshHost = z.strictObject({
  alias: SshTarget,
  hostName: Text(255).nullable(),
  user: Text(64).nullable(),
  port: z.int().min(1).max(65535).nullable(),
});
export type SshHost = z.infer<typeof SshHost>;

export const SshHostList = z.strictObject({
  hosts: z.array(SshHost).max(256),
  configFound: z.boolean(),
});
export type SshHostList = z.infer<typeof SshHostList>;

export const RemoteComputer = z.strictObject({
  id: ComputerId,
  name: z.string().trim().min(1).max(80),
  host: SshTarget,
  os: Text(32),
  arch: Text(32),
  icon: ComputerIcon.optional(),
  color: LibraryColor.optional(),
  addedAt: z.iso.datetime(),
});
export type RemoteComputer = z.infer<typeof RemoteComputer>;

export const RemoteComputerList = z.array(RemoteComputer).max(32);

export const TunnelState = z.enum(["connecting", "online", "retrying", "offline"]);
export type TunnelState = z.infer<typeof TunnelState>;

export const TunnelStatus = z.strictObject({
  computerId: ComputerId,
  state: TunnelState,
  problem: Text(200).nullable(),
});
export type TunnelStatus = z.infer<typeof TunnelStatus>;

export const JoinStep = z.enum(["check", "install", "join"]);
export type JoinStep = z.infer<typeof JoinStep>;

export const JoinProblem = z.enum([
  "denied",
  "host-key",
  "unreachable",
  "unknown-host",
  "timeout",
  "unsupported",
  "missing-build",
  "failed",
]);
export type JoinProblem = z.infer<typeof JoinProblem>;

export const JoinProgress = z.strictObject({
  joinId: z.string().regex(/^[a-z0-9-]{8,64}$/),
  host: SshTarget,
  step: JoinStep,
  state: z.enum(["running", "done", "failed"]),
  detail: Text(300).nullable(),
  problem: JoinProblem.nullable(),
  computer: RemoteComputer.nullable(),
});
export type JoinProgress = z.infer<typeof JoinProgress>;

export const JoinRequest = z.strictObject({
  joinId: JoinProgress.shape.joinId,
  host: SshTarget,
});
export type JoinRequest = z.infer<typeof JoinRequest>;

export const UpdateRemoteComputer = z.strictObject({
  id: ComputerId,
  name: z.string().trim().min(1).max(80).optional(),
  icon: ComputerIcon.optional(),
  color: LibraryColor.optional(),
});
export type UpdateRemoteComputer = z.infer<typeof UpdateRemoteComputer>;

export const RemovedComputer = z.strictObject({ id: ComputerId });

export const LiveAgent = z.strictObject({
  harness: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/),
  state: z.enum(["working", "needs-you", "done", "idle", "failed"]),
  detail: Text(200).nullable(),
});
export type LiveAgent = z.infer<typeof LiveAgent>;

export const LiveTerminal = z.strictObject({
  address: Text(64),
  sessionId: SessionId.nullable(),
  title: Text(240).nullable(),
  name: Text(120).nullable(),
  where: Text(240).nullable(),
  cwd: AbsolutePath.nullable(),
  startedAt: StartedAt.nullable().optional(),
  parent: Text(13).nullable(),
  agent: LiveAgent.nullable(),
});
export type LiveTerminal = z.infer<typeof LiveTerminal>;

export type LiveLayout =
  | { readonly kind: "pane"; readonly address: string }
  | {
      readonly kind: "split";
      readonly direction: "right" | "down";
      readonly children: readonly { readonly weight: number; readonly node: LiveLayout }[];
    };

export const LiveLayout: z.ZodType<LiveLayout> = z.lazy(() =>
  z.union([
    z.strictObject({ kind: z.literal("pane"), address: Text(64) }),
    z.strictObject({
      kind: z.literal("split"),
      direction: z.enum(["right", "down"]),
      children: z.array(z.strictObject({ weight: z.number().min(0).max(1000), node: LiveLayout })).max(16),
    }),
  ]),
);

export const LiveTab = z.strictObject({
  id: z.string().regex(/^[a-z0-9]{1,64}$/),
  name: Text(80),
  layout: LiveLayout,
  terminals: z.array(Text(64)).max(64),
});
export type LiveTab = z.infer<typeof LiveTab>;

export const LiveSpace = z.strictObject({
  id: z.string().regex(/^[a-z0-9]{1,64}$/),
  name: Text(80),
  folder: AbsolutePath.nullable(),
  tabs: z.array(LiveTab).max(64),
});
export type LiveSpace = z.infer<typeof LiveSpace>;

export const LiveState = z.enum(["starting", "ready", "missing", "unavailable"]);
export type LiveState = z.infer<typeof LiveState>;

const MachineId = Text(128)
  .min(1)
  .refine((id) => !/\p{Cc}/u.test(id));
const LiveMachine = z.strictObject({
  id: MachineId,
  name: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  state: z.enum(["connected", "connecting", "needs_login", "unreachable"]),
});
const LiveDetail = z.strictObject({
  turn: z.int().nonnegative(),
  program: Text(64).nullable(),
  parentId: SessionId.nullable(),
  childKind: SessionChildKind,
});

export const LiveWorld = z.object({
  state: LiveState,
  revision: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  session: Text(32).optional(),
  machineId: MachineId.optional(),
  machines: z.array(LiveMachine).max(32).optional(),
  hiddenFinished: z.int().nonnegative().optional(),
  details: z
    .record(Text(64), LiveDetail)
    .refine((entries) => Object.keys(entries).length <= 1000)
    .optional(),
  spaces: z.array(LiveSpace).max(64).default([]),
  terminals: z.array(LiveTerminal).max(1000).default([]),
});
export type LiveWorld = z.infer<typeof LiveWorld>;

export const LiveUnchanged = z.strictObject({ unchanged: z.literal(true), revision: z.int().min(0) });

export const ComputersRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("live"),
    id: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    computerId: ComputerId,
    since: z.int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  }),
]);
export type ComputersRequest = z.infer<typeof ComputersRequest>;

export const ComputersMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tunnels"), tunnels: z.array(TunnelStatus).max(32) }),
  z.strictObject({ kind: z.literal("live"), id: z.int(), world: LiveWorld.nullable() }),
]);
export type ComputersMessage = z.infer<typeof ComputersMessage>;

export const RemotePortRole = z.enum(["control", "attach", "computers"]);
export type RemotePortRole = z.infer<typeof RemotePortRole>;

export const RemotePortRequest = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/),
  role: RemotePortRole,
  computerId: ComputerId.nullable(),
});
export type RemotePortRequest = z.infer<typeof RemotePortRequest>;
