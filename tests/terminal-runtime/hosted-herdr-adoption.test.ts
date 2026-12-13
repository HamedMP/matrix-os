import { describe, expect, it } from "vitest";
import type { HostedHerdrAdoption } from "../../packages/terminal-runtime/src/hosted-herdr-adoption.js";
import { hostedHerdrFixture as fixture, hostedHerdrFixtureOwner as owner, hostedHerdrFixturePane as request } from "../helpers/hosted-herdr-fixture.js";

const size = { cols: 100, rows: 30 };

async function admit(adoption: HostedHerdrAdoption, expected = request) {
  const [candidate] = await adoption.discover(owner);
  return adoption.adopt(owner, { ...expected, proof: candidate!.proof });
}

describe("runtime-owned hosted Herdr adoption", () => {
  it("persists one canonical birth and attaches to the original Codex pane after reopening the registry", async () => {
    await fixture(async ({ create, calls, input }) => {
      const first = create();
      const admitted = await admit(first);
      expect(await admit(first)).toEqual(admitted);
      first.close();

      const reopened = create();
      expect(await reopened.list({ ...owner, runtimeId: "other" })).toEqual([]);
      expect(await reopened.list({ ...owner, ownerId: "other" })).toEqual([]);
      expect(await reopened.list(owner)).toEqual([expect.objectContaining({
        ...admitted,
        foreground: { name: "codex", agent: "codex" },
        agentSessionTitle: "Review changes",
      })]);
      const output: string[] = [];
      const viewer = await reopened.attach(owner, admitted.ref, admitted.incarnation, size, {
        onData: (data) => output.push(data.toString()),
        onClose: () => {},
      });
      expect(output).toEqual(["original pane replay"]);
      await viewer.write(Buffer.from("echo fixture\n"));
      await expect.poll(() => input).toEqual(["echo fixture\n"]);
      expect(calls.filter(({ method }) => method === "terminal.attach" || method === "terminal.run"))
        .toEqual([{ method: "terminal.attach", terminal: "t1j0" }]);
      viewer.close();
    });
  });

  it("retires the exact viewer on disconnect and requires fresh admission for the replacement birth", async () => {
    await fixture(async ({ create, calls, disconnect, changeBirth, changeCore, input }) => {
      const adoption = create();
      const old = await admit(adoption);
      let retired = false;
      const viewer = await adoption.attach(owner, old.ref, old.incarnation, size, {
        onData: () => {}, onClose: () => { retired = true; },
      });
      disconnect();
      await expect.poll(() => retired).toBe(true);
      await expect(viewer.write(Buffer.from("stale"))).rejects.toThrow();
      changeCore();
      changeBirth();
      expect(await adoption.list(owner)).toEqual([]);
      await expect(adoption.attach(owner, old.ref, old.incarnation, size, { onData: () => {}, onClose: () => {} })).rejects.toThrow();
      expect(calls.filter(({ method }) => method === "terminal.attach")).toHaveLength(1);
      expect(input).toEqual([]);
      const replacement = await admit(adoption, { ...request, createdAtMs: request.createdAtMs + 1 });
      expect(replacement.incarnation).not.toBe(old.incarnation);
      expect(replacement.ref).not.toEqual(old.ref);
    });
  });

  it("drops coalesced replay when the terminal.attach reply carries a different birth", async () => {
    await fixture(async ({ create, mismatchAttach }) => {
      const adoption = create();
      const admitted = await admit(adoption);
      mismatchAttach();
      const output: Buffer[] = [];
      await expect(adoption.attach(owner, admitted.ref, admitted.incarnation, size, {
        onData: (data) => output.push(data), onClose: () => {},
      })).rejects.toThrow();
      expect(output).toEqual([]);
    });
  });

  it("releases ownership and rejects a reopen dispatched while release is writing", async () => {
    await fixture(async ({ create, calls }) => {
      const adoption = create();
      const admitted = await admit(adoption);
      let concurrent: Promise<boolean> | undefined;
      await adoption.attach(owner, admitted.ref, admitted.incarnation, size, {
        onData: () => {},
        onClose: () => {
          concurrent = adoption.attach(owner, admitted.ref, admitted.incarnation, size, {
            onData: () => {}, onClose: () => {},
          }).then(() => true, () => false);
        },
      });
      await adoption.release(owner, admitted.ref, admitted.incarnation);
      expect(await concurrent).toBe(false);
      expect(calls.filter(({ method }) => method === "terminal.attach")).toHaveLength(1);
    });
  });

  it("unpublishes another core at the same address and birth until explicit re-admission", async () => {
    await fixture(async ({ create, calls, changeCore }) => {
      const adoption = create();
      const admitted = await admit(adoption);
      changeCore();
      expect(await adoption.list(owner)).toEqual([]);
      await expect(adoption.attach(owner, admitted.ref, admitted.incarnation, size, { onData: () => {}, onClose: () => {} })).rejects.toThrow();
      expect(calls.filter(({ method }) => method === "terminal.attach")).toEqual([]);
      const replacement = await admit(adoption);
      expect(replacement.ref).not.toEqual(admitted.ref);
      expect(replacement.incarnation).not.toBe(admitted.incarnation);
    });
  });

  it("requires a fresh admission after the same pane changes native groups", async () => {
    await fixture(async ({ create, setGroup }) => {
      const adoption = create();
      const original = await admit(adoption);
      setGroup("workspace_release");
      expect(await adoption.list(owner)).toEqual([]);
      await expect(adoption.attach(owner, original.ref, original.incarnation, size, { onData: () => {}, onClose: () => {} })).rejects.toThrow();
      const refreshed = await admit(adoption);
      expect(refreshed.ref).not.toEqual(original.ref);
      expect(await adoption.list(owner)).toEqual([expect.objectContaining({ ref: refreshed.ref, space: { id: "workspace_release", name: null } })]);
    });
  });

  it("ties topic and live agent status to the current exact foreground and clears both on a shell", async () => {
    await fixture(async ({ create, setReportedProgram }) => {
      const adoption = create();
      const admitted = await admit(adoption);
      expect(await adoption.list(owner)).toEqual([expect.objectContaining({
        ...admitted, agentSessionTitle: "Review changes", agentStatus: "working",
      })]);
      setReportedProgram("bash");
      const [row] = await adoption.list(owner);
      expect(row).toMatchObject({ ...admitted, foreground: { name: "bash" } });
      expect(row).not.toHaveProperty("agentStatus");
      expect(row).not.toHaveProperty("agentSessionTitle");
    });
  });

  it("omits a provider report timestamp predating the admitted physical birth", async () => {
    await fixture(async ({ create, expireReport }) => {
      const adoption = create();
      const admitted = await admit(adoption);
      expireReport();
      const [row] = await adoption.list(owner);
      expect(row).toMatchObject({ ...admitted, foreground: { name: "codex", agent: "codex" } });
      expect(row).not.toHaveProperty("agentStatus");
      expect(row).not.toHaveProperty("agentSessionTitle");
    });
  });

});
