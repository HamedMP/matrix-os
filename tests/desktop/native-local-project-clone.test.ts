import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalCheckoutBinding } from "../../desktop/src/main/project-checkouts/local-binding";
import { createNativeProjectCheckoutPort } from "../../desktop/src/main/project-checkouts/port";
import { createNativeProjectCheckoutStore } from "../../desktop/src/main/project-checkouts/store";

const exec = promisify(execFile);
const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-local-project-clone-"));
  roots.push(root);
  const home = join(root, "home");
  const source = join(home, "source");
  const parentFolder = join(home, "projects");
  const profileId = "00000000-0000-4000-8000-000000000001";
  await Promise.all([mkdir(source, { recursive: true }), mkdir(parentFolder, { recursive: true })]);
  const git = async (directory: string, ...args: string[]) => exec("git", [
    "-c", "user.name=Checkout fixture", "-c", "user.email=checkout@example.test", ...args,
  ], { cwd: directory, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  await git(source, "init", "-b", "main");
  await writeFile(join(source, "proof.txt"), "reviewed checkout fixture");
  await git(source, "add", "proof.txt");
  await git(source, "commit", "-m", "fixture");
  await git(source, "remote", "add", "origin", "https://github.com/owner/source.git");
  const transfer = vi.fn(async ({ destination }: { destination: string }) => {
    await git(home, "clone", "--", source, destination);
    await git(destination, "remote", "set-url", "origin", "https://github.com/owner/source.git");
  });
  const target = createLocalCheckoutBinding({ home, profileId, transfer });
  const port = createNativeProjectCheckoutPort({
    store: createNativeProjectCheckoutStore({ directory: join(root, "settings"), profileId }),
    bind: async (computerId) => computerId === "local" ? target : null,
    inventory: async () => [{ computerId: "local", status: "ready" }],
  });
  const opened = await port.resolveProjectCheckout({ computerId: "local", path: source });
  return { port, opened, transfer, parentFolder };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("This computer Clone here", () => {
  it("uses the saved recipe and actual checked-out files before adding the confirmed path", async () => {
    const { port, opened, transfer, parentFolder } = await fixture();
    const request = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_clone", parentFolder, name: "source" };
    const { projectId, computerId, clientRequestId } = request;
    const attempt = { projectId, computerId, clientRequestId };
    expect(await port.cloneHere(request)).toEqual({ ...attempt, status: "pending" });
    const path = join(parentFolder, request.name);
    await vi.waitFor(async () => expect(await port.getCloneHere(attempt)).toMatchObject({
      ...attempt, status: "confirmed", checkout: { path, git: { branch: "main", status: "clean" } },
    }));
    expect(await readFile(join(path, "proof.txt"), "utf8")).toBe("reviewed checkout fixture");
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer.mock.calls[0]?.[0]).toMatchObject({ recipe: { repository: "owner/source", protocol: "https" } });
    const replay = await port.cloneHere(request);
    expect(replay.status).toBe("confirmed");
    expect(transfer).toHaveBeenCalledTimes(1);
    expect((await port.readProject(projectId)).homeComputerId).toBeNull();
  });

  it("keeps an existing destination intact and records a bounded failure without cloning", async () => {
    const { port, opened, transfer, parentFolder } = await fixture();
    const request = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_conflict", parentFolder, name: "source" };
    const { projectId, computerId, clientRequestId } = request;
    const path = join(parentFolder, request.name);
    await mkdir(path);
    await writeFile(join(path, "keep.txt"), "owner data");
    await port.cloneHere(request);
    await vi.waitFor(async () => expect(await port.getCloneHere({ projectId, computerId, clientRequestId }))
      .toMatchObject({ status: "failed", code: "folder_conflict" }));
    expect(transfer).not.toHaveBeenCalled();
    expect(await readFile(join(path, "keep.txt"), "utf8")).toBe("owner data");
    expect((await port.readProject(projectId)).checkouts).toHaveLength(1);
  });
});
