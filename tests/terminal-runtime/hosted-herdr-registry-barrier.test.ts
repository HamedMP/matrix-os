import { describe, expect, it, vi } from "vitest";
import { hostedHerdrFixture, hostedHerdrFixtureOwner as owner, hostedHerdrFixturePane as request } from "../helpers/hosted-herdr-fixture.js";

const hooks = vi.hoisted(() => ({
  beforeWrite: undefined as (() => Promise<void>) | undefined,
  atBarrier: undefined as (() => void) | undefined,
}));

vi.mock("../../packages/terminal-runtime/src/workspace-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/terminal-runtime/src/workspace-store.js")>();
  return {
    ...actual,
    async writeTextAtomic(path: string, value: string) {
      if (path.endsWith("/hosted-herdr.json")) await hooks.beforeWrite?.();
      await actual.writeTextAtomic(path, value);
    },
  };
});

vi.mock("../../packages/terminal-runtime/src/hosted-herdr-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/terminal-runtime/src/hosted-herdr-registry.js")>();
  return {
    ...actual,
    createHostedHerdrRegistry(...args: Parameters<typeof actual.createHostedHerdrRegistry>) {
      const registry = actual.createHostedHerdrRegistry(...args);
      return {
        ...registry,
        readAfterUpdates() {
          hooks.atBarrier?.();
          return registry.readAfterUpdates();
        },
      };
    },
  };
});

describe("hosted Herdr list publication", () => {
  it("revalidates the observed core after an unrelated registry write delays publication", async () => {
    await hostedHerdrFixture(async ({ create, addUnrelatedPane, replaceCoreSocket }) => {
      const adoption = create();
      const [first] = await adoption.discover(owner);
      const admitted = await adoption.adopt(owner, { ...request, proof: first!.proof });
      expect(await adoption.list(owner)).toEqual([expect.objectContaining(admitted)]);

      addUnrelatedPane();
      const unrelated = (await adoption.discover(owner)).find(({ address }) => address === "t1j2")!;
      const writeEntered = Promise.withResolvers<void>();
      const finishWrite = Promise.withResolvers<void>();
      const listWaiting = Promise.withResolvers<void>();
      hooks.beforeWrite = async () => {
        writeEntered.resolve();
        await finishWrite.promise;
      };
      hooks.atBarrier = listWaiting.resolve;
      const mutation = adoption.adopt(owner, {
        session: unrelated.session, address: unrelated.address, createdAtMs: unrelated.createdAtMs, proof: unrelated.proof,
      });
      try {
        await writeEntered.promise;
        const listing = adoption.list(owner);
        await listWaiting.promise;
        await replaceCoreSocket();
        finishWrite.resolve();
        await mutation;
        expect(await listing).toEqual([]);
      } finally {
        finishWrite.resolve();
        hooks.beforeWrite = undefined;
        hooks.atBarrier = undefined;
        await mutation;
      }
    });
  });
});
