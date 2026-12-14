import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { Selection } from "../chat.ts";
import type { ProviderSession } from "../provider/ProviderAdapter.ts";
import { antigravity, cursor, decidePermission, fx, kiro, opencode } from "./acp.ts";
import { muse } from "./muse.ts";
import { pi } from "./pi.ts";
import { localRegistryDriver, registryEntries } from "./registry.ts";

const input = (): ProviderSession => ({
  binary: join(import.meta.dirname, "fixtures", "agent.ts"),
  cwd: import.meta.dirname,
  nativeThreadId: null,
  signal: AbortSignal.timeout(4500),
  text: "Hello",
  images: [],
  fork: false,
  selection: Selection.parse({ harness: "opencode", accountId: "acc_local", model: "default", effort: null }),
  started: vi.fn(),
  delta: vi.fn(),
  tool: vi.fn(),
  notice: vi.fn(),
  approve: vi.fn(async () => true),
});

test.each(Object.entries({ opencode, cursor, fx, kiro, antigravity, registry: localRegistryDriver([]) }))(
  "%s only approves once and does not replay historical replies on resume",
  async (_name, driver) => {
    const session = { ...input(), nativeThreadId: "test-session" };
    expect(await driver(session)).toEqual({ status: "completed" });
    expect(session.started).toHaveBeenCalledWith("test-session");
    expect(session.approve).toHaveBeenCalledWith("Test command", session.signal);
    expect(session.delta).toHaveBeenCalledTimes(1);
    expect(session.tool).toHaveBeenCalledWith("plan", expect.objectContaining({ status: "completed" }));
  },
);

test.each(Object.entries({ pi, muse }))("%s delivers a read-only text response", async (_name, driver) => {
  const session = input();
  expect(await driver(session)).toEqual({ status: "completed" });
  expect(session.delta).toHaveBeenCalledOnce();
});

test("persistent-only approval and mismatched sessions are cancelled without prompting", async () => {
  const session = input();
  const request = {
    sessionId: "test-session",
    toolCall: { title: "Run" },
    options: [{ kind: "allow_always", optionId: "all" }],
  };
  expect(await decidePermission(session, "test-session", request)).toEqual({ outcome: { outcome: "cancelled" } });
  expect(
    await decidePermission(session, "other", { ...request, options: [{ kind: "allow_once", optionId: "once" }] }),
  ).toEqual({ outcome: { outcome: "cancelled" } });
  expect(session.approve).not.toHaveBeenCalled();
});

test("registry listing never passes executable arguments through to the renderer", () => {
  const agent = {
    name: "Example",
    id: "example",
    version: "1",
    description: "Sample",
    distribution: { npx: { package: "example", args: ["untrusted"] } },
  };
  expect(
    registryEntries({ version: "1", agents: [agent, agent, { ...agent, id: "other", icon: "file:///etc" }] }),
  ).toEqual([{ name: "Example", id: "example", version: "1", description: "Sample", formats: ["npx"] }]);
});

test("aborting a permission request interrupts the child and ends the turn", async () => {
  const controller = new AbortController();
  const session = {
    ...input(),
    signal: controller.signal,
    approve: async () => {
      controller.abort();
      return false;
    },
  };
  expect(await opencode(session)).toEqual({ status: "interrupted" });
});
