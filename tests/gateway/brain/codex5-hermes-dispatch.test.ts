import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createHermesAppCompletion } from "../../../packages/gateway/src/app-ai/hermes-completion.js";
import * as credential from "../../../packages/gateway/src/app-ai/hermes-credential-proof.js";

it("withholds a Hermes prompt when its source changes during the final credential-file read", async () => {
  const root = await mkdtemp(join(tmpdir(), "brain-hermes-"));
  const homePath = join(root, "home");
  await mkdir(homePath, { mode: 0o700 });
  const fetchImpl = vi.fn(async () => Response.json({ model: "fixture", stop_reason: "end_turn", content: [{ type: "text", text: "answer" }] }));
  const adapter = createHermesAppCompletion({ homePath, runtimeSource: vi.fn(), fetchImpl });
  let fresh = true;
  const unchanged = vi.fn(async () => { fresh = false; });
  const proof = vi.spyOn(credential, "proveHermesAppCredential").mockResolvedValue({
    provider: "anthropic", model: "fixture", responseModels: ["fixture"], key: "fixture", accountId: undefined, unchanged, live: async () => {},
  });
  try {
    const input = {
      harness: {} as credential.HermesAppSelection["harness"], source: {} as credential.HermesAppSelection["source"],
      canonical: {} as credential.HermesAppSelection["canonical"], signal: AbortSignal.timeout(5000), prompt: "Earlier note contents",
      revalidate: async () => fresh, revalidateSources: async () => fresh,
    };
    await expect(adapter.generate(input)).rejects.toThrow("App AI sources changed");
    expect(unchanged).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally {
    proof.mockRestore();
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});
