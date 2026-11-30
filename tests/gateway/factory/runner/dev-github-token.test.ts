import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryDevGithubTokenSchema } from "@matrix-os/contracts/factory";
import {
  DEV_GITHUB_TOKEN_FILE, createDevGithubTokenStore,
} from "../../../../packages/gateway/src/factory/runner/dev-github-token.js";
import { createFactoryGithubTokens } from "../../../../packages/gateway/src/factory/runner/github-api.js";

const TOKEN = `github_pat_${"A".repeat(22)}_${"b".repeat(59)}`;
const OTHER = `github_pat_${"C".repeat(22)}_${"d".repeat(59)}`;

let home: string;
let logs: string[];
const log = (message: string) => { logs.push(message); };

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "factory-dev-token-"));
  logs = [];
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe("development GitHub token owner file", () => {
  it("accepts fine-grained and classic tokens and refuses anything else", () => {
    expect(FactoryDevGithubTokenSchema.safeParse(TOKEN).success).toBe(true);
    expect(FactoryDevGithubTokenSchema.safeParse(`ghp_${"a".repeat(36)}`).success).toBe(true);
    for (const bad of ["", "ghp_short", `github_pat_${"a".repeat(300)}`, `github_pat_${"a".repeat(30)}\nx`, `gho_${"a".repeat(36)}`, "token with spaces"]) {
      expect(FactoryDevGithubTokenSchema.safeParse(bad).success).toBe(false);
    }
  });

  // Fault detected: the pasted token was world-readable, or lost on restart.
  it("saves the token owner-only at ~/system/factory/dev-github-token and reads it back after a restart", async () => {
    const store = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await store.load();
    expect(store.current()).toBeNull();
    await store.save(TOKEN);
    expect(store.current()).toBe(TOKEN);
    const file = join(home, DEV_GITHUB_TOKEN_FILE);
    expect(DEV_GITHUB_TOKEN_FILE).toBe("system/factory/dev-github-token");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readFile(file, "utf8")).trim()).toBe(TOKEN);
    const restarted = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await restarted.load();
    expect(restarted.current()).toBe(TOKEN);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  it("prefers a saved token over the environment and falls back to the environment", async () => {
    const store = createDevGithubTokenStore({ homePath: home, envToken: OTHER, log });
    await store.load();
    expect(store.current()).toBe(OTHER);
    await store.save(TOKEN);
    expect(store.current()).toBe(TOKEN);
  });

  // Fault detected: a planted symlink, a loose file mode or junk content became the token (or crashed startup).
  it("ignores a symlinked, group-readable or malformed file without logging its content", async () => {
    await mkdir(join(home, "system", "factory"), { recursive: true });
    const file = join(home, DEV_GITHUB_TOKEN_FILE);
    const target = join(home, "elsewhere");
    await writeFile(target, TOKEN, { mode: 0o600 });
    await symlink(target, file);
    const linked = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await linked.load();
    expect(linked.current()).toBeNull();
    await rm(file);
    await writeFile(file, TOKEN, { mode: 0o644 });
    await chmod(file, 0o644);
    const loose = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await loose.load();
    expect(loose.current()).toBeNull();
    await rm(file);
    await writeFile(file, "not a token\n", { mode: 0o600 });
    const junk = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await junk.load();
    expect(junk.current()).toBeNull();
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(logs.join("\n")).not.toContain(TOKEN);
    expect(logs.join("\n")).not.toContain("not a token");
  });

  it("refuses to save an invalid token and leaves no file", async () => {
    const store = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await expect(store.save("ghp_short")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(stat(join(home, DEV_GITHUB_TOKEN_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  // Fault detected: a token pasted after startup never reached the runners, or a missing token minted "".
  it("feeds the token cache live and fails github_unavailable while no token is set", async () => {
    const store = createDevGithubTokenStore({ homePath: home, envToken: null, log });
    await store.load();
    const tokens = createFactoryGithubTokens({ source: { kind: "dev", token: () => store.current() }, log });
    await expect(tokens.get("acme/demo", "read")).rejects.toMatchObject({ code: "github_unavailable" });
    await store.save(TOKEN);
    expect(await tokens.get("acme/demo", "read")).toMatchObject({ token: TOKEN, botLogin: "dev" });
  });
});
