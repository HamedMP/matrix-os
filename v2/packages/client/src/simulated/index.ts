import {
  AccountId,
  ComputerId,
  ProjectId,
  SessionId,
  SpaceId,
  type AiAccount,
  type Computer,
  type Project,
  type Session,
  type Space,
} from "@mos/contracts";

import type { MatrixClient, WorldSnapshot } from "../index.ts";

const cmp = (slug: string) => ComputerId.parse(`cmp_${slug}`);
const prj = (slug: string) => ProjectId.parse(`prj_${slug}`);
const ses = (slug: string) => SessionId.parse(`ses_${slug}`);
const spc = (slug: string) => SpaceId.parse(`spc_${slug}`);
const acc = (slug: string) => AccountId.parse(`acc_${slug}`);

const computers: Computer[] = [
  { id: cmp("main"), name: "Main computer", connection: "cloud", reachability: "online", isThisComputer: false },
  { id: cmp("this"), name: "This computer", connection: "local", reachability: "online", isThisComputer: true },
  { id: cmp("build-server"), name: "build-server", connection: "ssh", reachability: "online", isThisComputer: false },
  {
    id: cmp("kiki-staging"),
    name: "kiki-staging",
    connection: "relay",
    reachability: "retrying",
    isThisComputer: false,
  },
  { id: cmp("old-laptop"), name: "old-laptop", connection: "relay", reachability: "offline", isThisComputer: false },
];

const projects: Project[] = [
  { id: prj("matrix-os"), computerId: cmp("main"), name: "matrix-os", path: "~/matrix-os", branch: "fix-ci" },
  {
    id: prj("matrix-os-site"),
    computerId: cmp("main"),
    name: "matrix-os-site",
    path: "~/matrix-os-site",
    branch: "main",
  },
  { id: prj("kiki"), computerId: cmp("main"), name: "kiki", path: "~/kiki", branch: "main" },
];

const at = "2026-12-14T09:00:00.000Z";

const sessions: Session[] = [
  {
    id: ses("fix-ci"),
    computerId: cmp("main"),
    projectId: prj("matrix-os"),
    kind: "agent",
    title: "fix-ci",
    harness: "Claude Code",
    accountId: acc("anthropic"),
    branch: null,
    status: "working",
    updatedAt: at,
  },
  {
    id: ses("ux-pass"),
    computerId: cmp("main"),
    projectId: prj("matrix-os"),
    kind: "agent",
    title: "ux-pass",
    harness: "Codex",
    accountId: acc("openai"),
    branch: "studio-v2",
    status: "needs-you",
    updatedAt: at,
  },
  {
    id: ses("flaky-reconnect"),
    computerId: cmp("main"),
    projectId: prj("matrix-os"),
    kind: "chat",
    title: "Flaky reconnect test",
    harness: null,
    accountId: null,
    branch: "fix-reconnect",
    status: "done",
    updatedAt: at,
  },
  {
    id: ses("dev-server"),
    computerId: cmp("main"),
    projectId: prj("matrix-os"),
    kind: "terminal",
    title: "dev server",
    harness: null,
    accountId: null,
    branch: null,
    status: "idle",
    updatedAt: at,
  },
  {
    id: ses("landing-copy"),
    computerId: cmp("main"),
    projectId: prj("kiki"),
    kind: "chat",
    title: "Landing copy",
    harness: null,
    accountId: null,
    branch: null,
    status: "idle",
    updatedAt: at,
  },
];

const spaces: Space[] = [
  { id: spc("release-day"), name: "Release day", icon: "rocket", tabCount: 3, computerCount: 3 },
  { id: spc("design-review"), name: "Design review", icon: "layers", tabCount: 3, computerCount: 1 },
  { id: spc("writing"), name: "Writing", icon: "feather", tabCount: 3, computerCount: 2 },
];

const accounts: AiAccount[] = [
  { id: acc("anthropic"), provider: "anthropic", label: "Anthropic · Finna", harness: "Claude Code" },
  { id: acc("openai"), provider: "openai", label: "OpenAI · Finna", harness: "Codex" },
];

export const simulatedWorld: WorldSnapshot = {
  computers,
  sessions,
  projects,
  spaces,
  accounts,
  openTabs: [ses("fix-ci"), ses("flaky-reconnect")],
};

export const freshInstallWorld: WorldSnapshot = {
  computers: [
    { id: cmp("this"), name: "This computer", connection: "local", reachability: "online", isThisComputer: true },
  ],
  sessions: [],
  projects: [],
  spaces: [],
  accounts: [],
  openTabs: [],
};

export const simulatedWorlds = { demo: simulatedWorld, fresh: freshInstallWorld } as const;
export type SimulatedWorldName = keyof typeof simulatedWorlds;

export const createSimulatedClient = (world: WorldSnapshot = simulatedWorld): MatrixClient => {
  const listeners = new Set<() => void>();
  return {
    snapshot: () => world,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
};
