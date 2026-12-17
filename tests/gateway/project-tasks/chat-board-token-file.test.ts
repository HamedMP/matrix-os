import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_BOARD_TOKEN_RELATIVE_DIR, createChatBoardTokenFiles } from "../../../packages/gateway/src/project-tasks/chat-board-token-file.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function home() {
  const root = await mkdtemp(join(tmpdir(), "matrix-chat-board-token-"));
  roots.push(root);
  return root;
}

// Fault detected: a finishing turn's cleanup removed the next turn's token, so `matrix tasks`
// in a steered chat lost its board access mid-turn.
describe("chat board token files", () => {
  it("keeps a newer turn's token when the previous turn clears its own", async () => {
    const files = createChatBoardTokenFiles({ homePath: await home() });
    const file = files.path("chat_a")!;
    expect(await files.write("chat_a", "first")).toBe(true);
    expect(await files.write("chat_a", "second")).toBe(true);
    expect(await files.clear("chat_a", "first")).toBe(true);
    expect((await readFile(file, "utf8")).trim()).toBe("second");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await files.clear("chat_a", "second");
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("sweeps tokens left by an earlier gateway without following symlinks, and rejects unsafe chat ids", async () => {
    const root = await home();
    const dir = join(root, CHAT_BOARD_TOKEN_RELATIVE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const outside = join(root, "keep.txt");
    await writeFile(outside, "keep");
    await writeFile(join(dir, "chat_old.token"), "stale\n", { mode: 0o600 });
    await symlink(outside, join(dir, "chat_link.token"));
    const files = createChatBoardTokenFiles({ homePath: root });
    expect(files.path("../escape")).toBeNull();
    expect(await files.write("../escape", "token")).toBe(false);
    expect(await files.write("chat_new", "token")).toBe(true);
    await expect(stat(join(dir, "chat_old.token"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(outside, "utf8")).toBe("keep");
  });
});
