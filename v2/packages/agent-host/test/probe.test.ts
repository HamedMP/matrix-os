import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "vite-plus/test";
import { ComputerId, HarnessStatus } from "../src/chat.ts";
import { probe } from "../src/provider/probe.ts";

const computer = ComputerId.parse("cmp_local");

test("probes only version and passive login status even when signed out", async () => {
  const home = mkdtempSync(join(import.meta.dirname, ".probe-"));
  const env = { PATH: home, HOME: home };
  try {
    const script = `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  --version) echo "v2.1.302 (CLI)" ;;
  "auth status --json") echo '{"loggedIn":true,"email":"sensitive"}' ;;
  "login status") echo "Not logged in" >&2; exit 1 ;;
  *) exit 2 ;;
esac`;
    for (const name of ["codex", "claude"]) writeFileSync(join(home, name), script, { mode: 0o700 });
    const claude = HarnessStatus.parse(await probe("claude-code", computer, env));
    expect(claude).toMatchObject({
      state: "ready",
      version: "2.1.302",
      binary: join(home, "claude"),
      capabilities: { approvals: { commands: true } },
    });
    expect(JSON.stringify(claude)).not.toContain("sensitive");
    expect(await probe("codex", computer, env)).toMatchObject({
      state: "signed-out",
      capabilities: { streamsText: false },
    });
    expect(await probe("hermes", computer, env)).toMatchObject({ state: "missing", binary: null });
    expect(readFileSync(join(home, "calls"), "utf8")).toBe("--version\nauth status --json\n--version\nlogin status\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test("a hung version probe cannot hold settings open", async () => {
  const home = mkdtempSync(join(import.meta.dirname, ".probe-"));
  try {
    writeFileSync(join(home, "claude"), "#!/bin/sh\nexec /bin/sleep 30\n", { mode: 0o700 });
    expect(await probe("claude-code", computer, { PATH: home, HOME: home })).toMatchObject({
      state: "broken",
      version: null,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 6000);

test("only a pinned operator profile with a successful login check exposes a local agent", async () => {
  const home = mkdtempSync(join(import.meta.dirname, ".probe-"));
  try {
    writeFileSync(
      join(home, "pi"),
      '#!/bin/sh\ncase "$*" in --version) echo 1.2.3;; status) exit 0;; *) exit 1;; esac',
      { mode: 0o700 },
    );
    const env = { PATH: home, HOME: home };
    expect((await probe("pi", computer, env)).models).toEqual([]);
    const profile = { version: "1.2.3", models: [{ id: "sample", name: "Sample" }] };
    const check = (arg: string) =>
      probe("pi", computer, {
        ...env,
        MATRIX_CHAT_PROFILES: JSON.stringify({ pi: { ...profile, statusArgs: [arg] } }),
      });
    expect(await check("status")).toMatchObject({
      state: "ready",
      models: [{ id: "sample" }],
      capabilities: { approvals: { commands: false } },
    });
    expect(await check("unknown")).toMatchObject({ state: "signed-out", models: [] });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
