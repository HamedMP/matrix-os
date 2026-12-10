import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportRunSchema, ScanResultSchema, WelcomeReportSchema } from "@matrix-os/contracts/setup-import";
import { isImportCredentialFile, redactImportTranscript } from "../../packages/gateway/src/setup-import/redaction.js";
import { scanHome } from "../../packages/gateway/src/setup-import/scanner.js";
import { createSetupImportService, type SetupImportService } from "../../packages/gateway/src/setup-import/service.js";
import { bootstrapSetupImportDatabase, SetupImportStore, type SetupImportDatabase } from "../../packages/gateway/src/setup-import/store.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const OWNER = "user_owner";

describe("setup import credential coverage", () => {
  it.each(["id_rsa", "id_ecdsa", "id_dsa", ".credentials.json", "oauth_creds.json", ".netrc", ".npmrc", ".pypirc", "export.key"])(
    "recognizes %s as a credential file", (filename) => {
      expect(isImportCredentialFile(filename)).toBe(true);
      expect(isImportCredentialFile("id_rsa.pub")).toBe(false);
    },
  );

  it.each([
    ["Google", "AIza" + "F".repeat(35)],
    ["Stripe secret", "sk_live_" + "fixture".repeat(4)],
    ["Stripe restricted", "rk_live_" + "fixture".repeat(4)],
    ["GitLab", "glpat-" + "fixture".repeat(4)],
    ["npm", "npm_" + "fixture".repeat(6)],
    ["Hugging Face", "hf_" + "fixture".repeat(6)],
    ["Slack", "xoxe-" + "fixture".repeat(4)],
  ])("redacts an unlabelled %s credential inside a transcript", (_provider, value) => {
    const bytes = Buffer.from(JSON.stringify({ message: `before ${value} after` }) + "\n");
    const result = redactImportTranscript("history.jsonl", bytes).toString();
    expect(result.includes(value)).toBe(false);
    expect(JSON.parse(result)).toEqual({ message: "before [redacted] after" });
  });
});

async function put(path: string, body: string | Buffer) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, body);
}

async function seedHome(home: string, outside: string) {
  for (let index = 0; index < 12; index += 1) await put(join(home, ".claude/projects/app", `s${index}.jsonl`), `{"n":${index}}\n`);
  await put(join(home, ".claude/skills/release/SKILL.md"), "# release");
  await put(join(home, ".claude.json"), JSON.stringify({ mcpServers: { github: {}, linear: {} } }));
  await put(join(home, ".codex/sessions/2026/one.jsonl"), "{}\n");
  await put(join(home, ".codex/config.toml"), "[mcp_servers.docs]\ncommand = \"docs\"\n");
  await mkdir(join(home, ".config/herdr"), { recursive: true });
  // A symlinked transcript folder pointing outside the home is never followed.
  await put(join(outside, "secret.jsonl"), "{\"secret\":true}\n");
  await symlink(outside, join(home, ".claude/projects/escape"));
}

describe("setup import scanner", () => {
  let home: string;
  let outside: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "matrix-scan-home-"));
    outside = await mkdtemp(join(tmpdir(), "matrix-scan-outside-"));
    await seedHome(home, outside);
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  // Fault: the scan follows a symlink out of the home folder and counts (then imports) foreign files.
  it("counts sessions, skills and MCPs in fixed roots without following symlinks", async () => {
    const tools = await scanHome(home);
    const claude = tools.find((tool) => tool.source === "claude-code")!;
    expect(claude).toMatchObject({ found: true, counts: { sessions: 12, skills: 1, mcps: 2, livePanes: 0 }, highlights: ["12 sessions", "1 skill", "2 MCPs"] });
    expect(claude.transcriptFiles.every((path) => path.startsWith(home) && !path.includes("escape"))).toBe(true);
    expect(tools.find((tool) => tool.source === "codex")).toMatchObject({ counts: { sessions: 1, mcps: 1 } });
    expect(tools.find((tool) => tool.source === "herdr")).toMatchObject({ found: true, highlights: ["config found"] });
    expect(tools.find((tool) => tool.source === "cursor")).toMatchObject({ found: false });
    const { transcriptFiles: _files, ...shown } = claude;
    expect(ScanResultSchema.parse({ computerId: "local", computerName: "Main computer", scannedAt: new Date().toISOString(), tools: [shown] }).tools).toHaveLength(1);
  });

  it("excludes credential files even in a tool folder that also contains transcripts", async () => {
    const root = join(home, ".gemini/antigravity-cli/brain/sample");
    await put(join(root, "session.json"), '{"sessionId":"sample"}');
    await put(join(root, "auth.json"), '{"fixture":"synthetic credential data"}');
    await put(join(root, "credentials.json"), '{"fixture":"synthetic credential data"}');
    await put(join(root, ".credentials.json"), '{"fixture":"synthetic credential data"}');
    await put(join(root, "oauth_creds.json"), '{"fixture":"synthetic credential data"}');
    const tool = (await scanHome(home)).find((candidate) => candidate.source === "antigravity");
    expect(tool).toMatchObject({ counts: { sessions: 1 }, transcriptFiles: [join(root, "session.json")] });
  });

  it("finds Claude CLI and embedded Desktop transcripts in the configured XDG directory", async () => {
    const config = join(home, "fixture-config");
    const cli = join(config, "claude/projects/second/cli.jsonl");
    const desktopStore = join(config, "Claude/claude-code-sessions/session-one");
    const desktop = join(desktopStore, ".claude/projects/app/desktop.jsonl");
    await put(cli, '{"sessionId":"fixture-cli"}\n');
    await put(desktop, '{"sessionId":"fixture-desktop"}\n');
    await put(join(desktopStore, "audit.jsonl"), '{"kind":"synthetic audit entry"}\n');

    const tools = await scanHome(home, { env: { XDG_CONFIG_HOME: config }, platform: "linux" });
    const claude = tools.find((tool) => tool.source === "claude-code")!;
    expect(claude.counts.sessions).toBe(14);
    expect(claude.transcriptFiles).toEqual(expect.arrayContaining([cli, desktop]));
    expect(claude.transcriptFiles).not.toContain(join(desktopStore, "audit.jsonl"));
  });

  it("does not treat a same-home directory alias as a separate installed tool profile", async () => {
    const profile = join(home, "renamed-codex");
    await rename(join(home, ".codex"), profile);
    await symlink(profile, join(home, ".codex"));
    const tools = await scanHome(home);
    expect(tools.find((tool) => tool.source === "codex")).toMatchObject({ found: false, transcriptFiles: [] });
  });

  it.each([
    ["codex", "CODEX_HOME", "archived_sessions/rollout-example.json"],
    ["cursor", "CURSOR_CONFIG_DIR", "projects/app/agent-transcripts/session/example.jsonl"],
  ] as const)("finds %s transcripts in its configured profile", async (source, key, file) => {
    const profile = join(home, "fixture-profile");
    const transcript = join(profile, file);
    await put(transcript, '{"sessionId":"fixture-session"}\n');
    const tools = await scanHome(home, { env: { [key]: profile } });
    expect(tools.find((tool) => tool.source === source)).toMatchObject({ counts: { sessions: 1 }, transcriptFiles: [transcript] });
  });

  it("finds the configured Pi session directory and OMP transcript profiles", async () => {
    const sessions = join(home, "fixture-pi-sessions");
    const transcripts = [
      join(sessions, "project/pi.jsonl"),
      join(home, ".omp/agent/sessions/project/omp.jsonl"),
      join(home, ".omp/profiles/work/agent/sessions/project/profile.jsonl"),
      join(home, ".local/share/omp/sessions/project/xdg.jsonl"),
    ];
    for (const [index, path] of transcripts.entries()) {
      await put(path, JSON.stringify({ type: "session", id: `fixture-${index}` }) + "\n");
    }
    await put(join(home, ".omp/profiles/work/audit.jsonl"), '{"kind":"synthetic audit entry"}\n');

    const tools = await scanHome(home, { env: { PI_CODING_AGENT_SESSION_DIR: sessions } });
    const pi = tools.find((tool) => tool.source === "pi")!;
    expect(pi.counts.sessions).toBe(transcripts.length);
    expect(pi.transcriptFiles).toEqual(expect.arrayContaining(transcripts));
  });
});

describe("setup import service", () => {
  let engine: Awaited<ReturnType<typeof createTestPGlite>>;
  let db: Kysely<SetupImportDatabase>;
  let home: string;
  let outside: string;
  let matrixHome: string;
  let service: SetupImportService;

  beforeEach(async () => {
    engine = await createTestPGlite();
    db = new Kysely<SetupImportDatabase>({ dialect: engine.dialect });
    await bootstrapSetupImportDatabase(db);
    await bootstrapSetupImportDatabase(db);
    home = await mkdtemp(join(tmpdir(), "matrix-import-home-"));
    outside = await mkdtemp(join(tmpdir(), "matrix-import-outside-"));
    matrixHome = await mkdtemp(join(tmpdir(), "matrix-import-mx-"));
    await seedHome(home, outside);
    service = createSetupImportService({ store: new SetupImportStore(db), scanHome: home, matrixHome });
  });
  afterEach(async () => {
    await service.close();
    await db.destroy();
    for (const dir of [home, outside, matrixHome]) await rm(dir, { recursive: true, force: true });
  });

  async function settled(runId: string) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const run = await service.getRun(OWNER, runId);
      if (run.status !== "running") return run;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("import did not settle");
  }

  it("refuses to scan another computer until matrix-node can scan it", async () => {
    await expect(service.scan(OWNER, "node-thinkpad")).rejects.toMatchObject({ code: "unavailable" });
    expect(await service.targets(OWNER)).toEqual([{ computerId: "local", computerName: "Main computer", toolsFound: null }]);
    await service.scan(OWNER, "local");
    expect((await service.targets(OWNER))[0]!.toolsFound).toBe(3);
  });

  // Fault: files are copied before the owner confirms, or a re-run imports the same history twice.
  it("copies nothing at preview, imports history once on apply, and skips it on a re-run", async () => {
    await service.scan(OWNER, "local");
    const preview = await service.createRun(OWNER, "local", ["claude-code", "codex"]);
    expect(ImportRunSchema.parse(preview)).toMatchObject({ status: "preview", progress: { done: 0, total: 13 } });
    expect(preview.items.map((item) => item.id)).toEqual(["history-claude-code", "history-codex"]);
    await expect(readdir(join(matrixHome, "history"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(service.apply(OWNER, { runId: preview.id, baseRevision: 5 })).rejects.toMatchObject({ code: "conflict" });

    await service.apply(OWNER, { runId: preview.id, baseRevision: preview.revision });
    const done = await settled(preview.id);
    expect(done).toMatchObject({ status: "completed", insights: "done", progress: { done: 13, total: 13 } });
    expect(await readdir(join(matrixHome, "history/claude-code"))).toHaveLength(12);
    expect(done.items[0]!.summary).toBe("12 imported");

    const again = await service.createRun(OWNER, "local", ["claude-code"]);
    await service.apply(OWNER, { runId: again.id, baseRevision: again.revision });
    expect((await settled(again.id)).items[0]!.summary).toBe("0 imported · 12 already here");
    expect(await readdir(join(matrixHome, "history/claude-code"))).toHaveLength(12);
  });

  it("reopens a gracefully stopped import at its checkpoint and resumes the same run", async () => {
    for (let index = 0; index < 50; index += 1) {
      await put(join(home, ".codex/sessions/2026", `fixture-${index}.jsonl`), JSON.stringify({ fixture: index }) + "\n");
    }
    const store = new SetupImportStore(db);
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const record = store.recordFile.bind(store);
    vi.spyOn(store, "recordFile").mockImplementationOnce(async (...args) => {
      entered.resolve();
      await proceed.promise;
      return record(...args);
    });
    const createService = () => createSetupImportService({ store, scanHome: home, matrixHome });
    service = createService();
    const preview = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: preview.id, baseRevision: preview.revision });
    await entered.promise;
    const shutdown = service.close();
    proceed.resolve();
    await shutdown;

    service = createService();
    const paused = await service.getRun(OWNER, preview.id);
    expect(paused).toMatchObject({ status: "paused", progress: { done: 50, total: 51 }, checkpointAt: expect.any(String) });
    const history = join(matrixHome, "history/codex");
    expect(await readdir(history)).toHaveLength(50);

    const replayEntered = Promise.withResolvers<void>();
    const replayProceed = Promise.withResolvers<void>();
    const isImported = store.isImported.bind(store);
    vi.spyOn(store, "isImported").mockImplementationOnce(async (...args) => {
      replayEntered.resolve();
      await replayProceed.promise;
      return isImported(...args);
    });
    const restarted = await service.control(OWNER, { runId: paused.id, baseRevision: paused.revision, action: "resume" });
    expect(restarted).toMatchObject({ id: preview.id, status: "running" });
    await replayEntered.promise;
    const secondShutdown = service.close();
    replayProceed.resolve();
    await secondShutdown;

    service = createService();
    const pausedAgain = await service.getRun(OWNER, preview.id);
    expect(pausedAgain).toMatchObject({ status: "paused", progress: { done: 50, total: 51 } });
    expect(await readdir(history)).toHaveLength(50);

    await service.control(OWNER, { runId: pausedAgain.id, baseRevision: pausedAgain.revision, action: "resume" });
    expect(await settled(preview.id)).toMatchObject({ status: "completed", progress: { done: 51, total: 51 } });
    expect(await readdir(history)).toHaveLength(51);
    expect(await store.importedBySource(OWNER)).toEqual([{ source: "codex", files: 51 }]);
  });

  it("strips inline credentials before writing history and deduplicates the same source on retry", async () => {
    const sourcePath = join(home, ".codex/sessions/2026/one.jsonl");
    const fixtureKey = "fixture-provider-value";
    const fixtureToken = "fixture-auth-value";
    const fixturePassword = "fixture password with spaces";
    const fixturePem = "synthetic private key body";
    const fixtureApiToken = "sk-setup_import_fixture_1234567890";
    const input = JSON.stringify({
      sessionId: "fixture-session",
      cwd: "/home/demo/project",
      config: { OPENAI_API_KEY: fixtureKey, headers: { Authorization: `Basic ${fixtureToken}` } },
      message: `PASSWORD="${fixturePassword}"\n-----BEGIN PRIVATE KEY-----\n${fixturePem}\n-----END PRIVATE KEY-----`,
      providerOutput: fixtureApiToken,
    }) + "\n";
    await put(sourcePath, input);

    const run = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: run.id, baseRevision: run.revision });
    expect(await settled(run.id)).toMatchObject({ status: "completed", counts: { imported: 1 } });
    const dir = join(matrixHome, "history/codex");
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    const output = await readFile(join(dir, names[0]!), "utf8");
    for (const credential of [fixtureKey, fixtureToken, fixturePassword, fixturePem, fixtureApiToken]) {
      expect(output.includes(credential)).toBe(false);
    }
    expect(JSON.parse(output)).toMatchObject({ sessionId: "fixture-session", cwd: "/home/demo/project" });
    expect(await readFile(sourcePath, "utf8")).toBe(input);

    const retry = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: retry.id, baseRevision: retry.revision });
    expect((await settled(retry.id)).items[0]!.summary).toBe("0 imported · 1 already here");
    expect(await readdir(dir)).toEqual(names);
  });

  it("imports archived and legacy Codex sessions, deduping compressed rollouts by source bytes", async () => {
    const archived = join(home, ".codex/archived_sessions");
    const legacy = join(home, ".codex/sessions/2026");
    const compressed = zstdCompressSync(Buffer.from('{"id":"compressed","token":"fixture archive token"}\n'));
    const json = '{"id":"legacy","config":{"password":"fixture legacy password"}}\n';
    const jsonl = '{"id":"archived","message":"A former session"}\n';
    const malformed = Buffer.from("synthetic invalid compressed bytes");
    await put(join(archived, "rollout-compressed.jsonl.zst"), compressed);
    await put(join(archived, "rollout-archived.jsonl"), jsonl);
    await put(join(archived, "rollout-corrupt.jsonl.zst"), malformed);
    await put(join(legacy, "rollout-legacy.json"), json);
    await put(join(legacy, "workspace.json"), '{"name":"synthetic workspace metadata"}');

    const scan = await service.scan(OWNER, "local");
    expect(scan.tools.find((tool) => tool.source === "codex")?.counts.sessions).toBe(5);
    const run = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: run.id, baseRevision: run.revision });
    expect((await settled(run.id)).items[0]!.summary).toBe("4 imported · 1 skipped");

    const history = join(matrixHome, "history/codex");
    const digest = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");
    const stored = (content: Buffer | string) => readFile(join(history, digest(content) + ".jsonl"), "utf8");
    expect(JSON.parse(await stored(compressed))).toEqual({ id: "compressed", token: "[redacted]" });
    expect(JSON.parse(await stored(json))).toEqual({ id: "legacy", config: { password: "[redacted]" } });
    expect(await stored(jsonl)).toBe(jsonl);
    await expect(stored(malformed)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(archived, "rollout-compressed.jsonl.zst"))).toEqual(compressed);

    const retry = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: retry.id, baseRevision: retry.revision });
    expect((await settled(retry.id)).items[0]!.summary).toBe("0 imported · 4 already here · 1 skipped");
    expect(await readdir(history)).toHaveLength(4);
  });

  it.each([
    { entry: "a recorded legacy copy", recorded: true, sanitized: false, warning: "0 imported · 1 already here" },
    { entry: "an unrecorded legacy copy", recorded: false, sanitized: false, warning: "0 imported · 1 skipped" },
    { entry: "a sanitized copy from an interrupted import", recorded: false, sanitized: true, warning: "1 imported" },
  ])("preserves $entry and records only verified new history", async ({ recorded, sanitized, warning }) => {
    const input = '{"api_key":"fixture-legacy-key","sessionId":"sample"}\n';
    const safe = '{"api_key":"[redacted]","sessionId":"sample"}\n';
    const digest = createHash("sha256").update(input).digest("hex");
    const sourcePath = join(home, ".codex/sessions/2026/one.jsonl");
    const target = join(matrixHome, "history/codex", `${digest}.jsonl`);
    const historicalBytes = sanitized ? safe : input;
    await put(sourcePath, input);
    await put(target, historicalBytes);
    const old = await service.createRun(OWNER, "local", ["codex"]);
    if (recorded) {
      await new SetupImportStore(db).recordFile(OWNER, {
        runId: old.id, itemId: "history-codex", source: "codex", sha256: digest,
        targetPath: target, bytes: Buffer.byteLength(input),
      });
    }

    const run = await service.createRun(OWNER, "local", ["codex"]);
    await service.apply(OWNER, { runId: run.id, baseRevision: run.revision });
    expect((await settled(run.id)).items[0]!.summary).toBe(warning);
    expect(await readFile(target, "utf8")).toBe(historicalBytes);
    expect(await readFile(sourcePath, "utf8")).toBe(input);
    const active = await db.selectFrom("setup_import_files").select(["run_id", "content_sha256"])
      .where("undone_at", "is", null).execute();
    expect(active).toEqual(recorded || sanitized ? [{ run_id: recorded ? old.id : run.id, content_sha256: digest }] : []);
  });

  it("imports only legacy OpenClaw session transcripts from the owner profile", async () => {
    const profile = join(home, "fixture-openclaw");
    const agent = join(profile, "agents/fixture-agent");
    const transcript = join(agent, "sessions/session-one.jsonl");
    const input = '{"type":"message","payload":{"clientSecret":"fixture credential"}}\n';
    await put(transcript, input);
    await put(join(agent, "sessions/session-two.jsonl.deleted.fixture"), '{"type":"session","id":"deleted"}\n');
    await put(join(agent, "sessions/sessions.json"), '{"fixtureIndex":true}');
    await put(join(agent, "agent/audit.jsonl"), '{"kind":"synthetic audit entry"}\n');
    service = createSetupImportService({
      store: new SetupImportStore(db), scanHome: home, matrixHome,
      scanner: (root) => scanHome(root, { env: { OPENCLAW_STATE_DIR: profile } }),
    });

    const scan = await service.scan(OWNER, "local");
    expect(scan.tools.find((tool) => tool.source === "openclaw")).toMatchObject({ found: true, counts: { sessions: 1 } });
    const run = await service.createRun(OWNER, "local", ["openclaw"]);
    await service.apply(OWNER, { runId: run.id, baseRevision: run.revision });
    expect((await settled(run.id)).items[0]!.summary).toBe("1 imported");
    const history = join(matrixHome, "history/openclaw");
    const digest = createHash("sha256").update(input).digest("hex");
    expect(await readdir(history)).toEqual([`${digest}.jsonl`]);
    expect(JSON.parse(await readFile(join(history, `${digest}.jsonl`), "utf8"))).toEqual({ type: "message", payload: { clientSecret: "[redacted]" } });
    expect(await readFile(transcript, "utf8")).toBe(input);
  });

  it("undoes an item by removing only the files it wrote, then reports on what is left", async () => {
    const run = await service.createRun(OWNER, "local", ["claude-code", "codex"]);
    await service.apply(OWNER, { runId: run.id, baseRevision: run.revision });
    await settled(run.id);
    const report = WelcomeReportSchema.parse(await service.welcomeReport(OWNER, run.id));
    expect(report).toMatchObject({ status: "ready", sessions: 13 });
    const undone = await service.undoItem(OWNER, run.id, "history-claude-code");
    expect(undone.items[0]!.status).toBe("undone");
    expect(await readdir(join(matrixHome, "history/claude-code"))).toHaveLength(0);
    expect(await readdir(join(matrixHome, "history/codex"))).toHaveLength(1);
    expect(await service.welcomeReport(OWNER, run.id)).toEqual({ status: "unavailable", reason: "not_enough_sessions" });
    await expect(service.undoItem("user_other", run.id, "history-codex")).rejects.toMatchObject({ code: "not_found" });
  });

  it("controls a run with its revision and skips insights on request", async () => {
    const run = await service.createRun(OWNER, "local", ["codex"]);
    const skipped = await service.control(OWNER, { runId: run.id, action: "skip_insights", baseRevision: run.revision });
    expect(skipped.insights).toBe("skipped");
    await expect(service.control(OWNER, { runId: run.id, action: "cancel", baseRevision: run.revision })).rejects.toMatchObject({ code: "conflict" });
    expect((await service.control(OWNER, { runId: run.id, action: "cancel", baseRevision: skipped.revision })).status).toBe("cancelled");
  });
});
