import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { agentResumeArgv, resolveAgentResume } from "../../packages/terminal-runtime/src/agent-resume.js";

test.each([
  ["claude", ["claude", "--resume", "id"]],
  ["codex", ["codex", "resume", "id"]],
  ["opencode", ["opencode", "--session", "id"]],
  ["pi", ["pi", "--session", "id"]],
  ["agy", ["agy", "--conversation", "id"]],
] as const)("relaunches an idle agent with its resume command (%s)", (agent, argv) => {
  expect(agentResumeArgv(agent, "id")).toEqual(argv);
});

test("picks the newest Codex session matching cwd", async () => {
  const home = await mkdtemp(join(tmpdir(), "mxresume-"));
  try {
    const sessions = join(home, ".codex", "sessions");
    await mkdir(sessions, { recursive: true });
    const cwd = join(home, "project");
    for (const [id, fileCwd, timestamp] of [
      ["older", cwd, "2026-01-01"], ["newer", cwd, "2026-01-02"], ["other", home, "2026-01-03"],
    ] as const) {
      await writeFile(join(sessions, `${id}.jsonl`), JSON.stringify({ type: "session_meta", payload: { id, cwd: fileCwd, timestamp } }) + "\n");
    }
    expect(await resolveAgentResume("codex", cwd, { HOME: home })).toEqual({
      argv: ["codex", "resume", "newer"], resumed: true,
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("starts fresh with a notice when no session id is found", async () => {
  const home = await mkdtemp(join(tmpdir(), "mxresume-"));
  try {
    expect(await resolveAgentResume("codex", home, { HOME: home })).toEqual({
      argv: ["codex"], resumed: false, notice: "No matching agent session found · started fresh",
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("uses Antigravity's workspace-keyed conversation cache", async () => {
  const home = await mkdtemp(join(tmpdir(), "mxresume-"));
  try {
    const cache = join(home, ".gemini", "antigravity-cli", "cache");
    const cwd = join(home, "project");
    await mkdir(cache, { recursive: true });
    await writeFile(join(cache, "last_conversations.json"), JSON.stringify({ [home]: "other-repo", [cwd]: "same-repo" }));
    expect(await resolveAgentResume("agy", cwd, { HOME: home })).toEqual({
      argv: ["agy", "--conversation", "same-repo"], resumed: true,
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});
