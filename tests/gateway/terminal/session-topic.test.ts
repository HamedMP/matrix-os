import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalSessionTopicReader } from "../../../packages/gateway/src/terminal/session-topic.js";
import type { TerminalNativeSessionFacts } from "../../../packages/gateway/src/terminal/native-session-facts.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

const query = {
  ownerId: "user_owner", computerId: "machine_laptop",
  workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}`,
};
const nativeSessionId = "01234567-abcd-4567-8012-abcdef123456";
const siblingId = "01234567-abcd-4567-8012-fedcba123456";

async function setup() {
  const homePath = await mkdtemp(join(tmpdir(), "ws1-topic-"));
  directories.push(homePath);
  const transcriptPath = join(homePath, ".claude", "projects", "workspace", nativeSessionId + ".jsonl");
  await mkdir(dirname(transcriptPath), { recursive: true });
  const put = (path: string, records: unknown[]) => writeFile(path, records.map(record => JSON.stringify(record)).join("\n") + "\n");
  const ownerRead = vi.fn(async (requested: typeof query): Promise<TerminalNativeSessionFacts | null> =>
    Object.keys(query).every(key => requested[key as keyof typeof query] === query[key as keyof typeof query])
      ? { harness: "claude", nativeSessionId, cwd: "workspace", transcriptPath } : null,
  );
  return { homePath, transcriptPath, put, ownerRead };
}

describe("terminal session topic from verified provider metadata", () => {
  it("uses a real Claude title, then a summary, and never reads a user message as the topic", async () => {
    const { homePath, transcriptPath, ownerRead, put } = await setup();
    const read = terminalSessionTopicReader({ homePath, readNativeSession: ownerRead });
    const records = [
      { type: "user", message: { content: "private first prompt" } },
      { type: "summary", summary: "Earlier summary" },
      { type: "custom-title", customTitle: "ENG-535 messaging bridge" },
      { type: "summary", summary: "Later automatic summary" },
    ];
    await put(transcriptPath, records);
    expect(await read(query)).toBe("ENG-535 messaging bridge");
    ownerRead.mockImplementationOnce(async () => ({ harness: "claude", nativeSessionId, cwd: "workspace", transcriptPath }))
      .mockResolvedValueOnce(null);
    expect(await read(query)).toBeNull();
    await put(transcriptPath, records.filter(record => record.type !== "custom-title"));
    expect(await read(query)).toBe("Later automatic summary");
    await put(transcriptPath, [records[0]]);
    expect(await read(query)).toBeNull();
  });

  it("requires the same owner, computer and incarnation and rejects sibling and symlink paths", async () => {
    const { homePath, transcriptPath, ownerRead, put } = await setup();
    const read = terminalSessionTopicReader({ homePath, readNativeSession: ownerRead });
    await put(transcriptPath, [{ type: "custom-title", customTitle: "Bound title" }]);
    for (const mismatch of [{ ownerId: "user_other" }, { computerId: "other" }, { incarnation: `ti_${"4".repeat(32)}` }]) {
      expect(await read({ ...query, ...mismatch })).toBeNull();
    }
    const siblingPath = join(dirname(transcriptPath), siblingId + ".jsonl");
    await put(siblingPath, [{ type: "custom-title", customTitle: "Sibling title" }]);
    ownerRead.mockResolvedValue({ harness: "claude", nativeSessionId, cwd: "workspace", transcriptPath: siblingPath });
    expect(await read(query)).toBeNull();
    await rm(transcriptPath);
    await symlink(siblingPath, transcriptPath);
    ownerRead.mockResolvedValue({ harness: "claude", nativeSessionId, cwd: "workspace", transcriptPath });
    expect(await read(query)).toBeNull();
  });

  it("accepts only a Codex metadata row for the verified session and rejects oversized topics", async () => {
    const { homePath, ownerRead, put } = await setup();
    const index = join(homePath, ".codex", "session_index.jsonl");
    await mkdir(dirname(index), { recursive: true });
    const rows = [
      { id: nativeSessionId, thread_name: "Old thread name" },
      { id: nativeSessionId, thread_name: "Latest thread name" },
      { id: siblingId, thread_name: "Different conversation" },
    ];
    ownerRead.mockResolvedValue({ harness: "codex", nativeSessionId, cwd: "workspace" });
    const read = terminalSessionTopicReader({ homePath, readNativeSession: ownerRead });
    await put(index, rows);
    expect(await read(query)).toBe("Latest thread name");
    await put(index, [{ id: nativeSessionId, thread_name: "x".repeat(4096) }]);
    expect(await read(query)).toBeNull();
  });
});
