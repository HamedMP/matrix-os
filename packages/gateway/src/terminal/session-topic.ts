import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod/v4";
import type { TerminalNativeSessionFacts, TerminalNativeSessionFactsReader, TerminalNativeSessionKey } from "./native-session-facts.js";

const MAX_TAIL_BYTES = 64 * 1024;
const MAX_METADATA_LINE = 4 * 1024;
const SessionId = z.uuid();
const DisplayTopic = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]+$/u);

function metadataPath(home: string, facts: TerminalNativeSessionFacts): string | null {
  if (!SessionId.safeParse(facts.nativeSessionId).success) return null;
  if (facts.harness === "codex") return join(home, ".codex", "session_index.jsonl");
  if (facts.harness !== "claude" || !facts.transcriptPath) return null;
  const path = facts.transcriptPath;
  const parts = relative(home, path).split(sep);
  return parts.length === 4 && parts[0] === ".claude" && parts[1] === "projects"
    && dirname(dirname(path)) === join(home, ".claude", "projects")
    && basename(path) === facts.nativeSessionId + ".jsonl" ? path : null;
}

function readTopic(data: Buffer, isTail: boolean, facts: TerminalNativeSessionFacts): string | null {
  const text = data.toString("utf8");
  const lines = text.split("\n");
  if (isTail) lines.shift(); // The first line can start in a different record.
  lines.pop(); // A partial append does not establish a title.
  let fallback: string | null = null;
  for (const line of lines.reverse()) {
    if (line.length === 0 || line.length > MAX_METADATA_LINE) continue;
    let record: unknown;
    try { record = JSON.parse(line); }
    catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (!record || typeof record !== "object") continue;
    if (facts.harness === "codex") {
      if ("id" in record && record.id === facts.nativeSessionId && "thread_name" in record) {
        return DisplayTopic.safeParse(record.thread_name).data ?? null;
      }
    } else if ("type" in record && (!("sessionId" in record) || record.sessionId === facts.nativeSessionId)) {
      if (record.type === "custom-title" && "customTitle" in record) {
        const title = DisplayTopic.safeParse(record.customTitle).data;
        if (title) return title;
      }
      if (!fallback && record.type === "summary" && "summary" in record) {
        fallback = DisplayTopic.safeParse(record.summary).data ?? null;
      }
    }
  }
  return fallback;
}

/** A single provider title read, reached only through the live native session proof. */
export function terminalSessionTopicReader(options: { homePath: string; readNativeSession: TerminalNativeSessionFactsReader }) {
  return async (key: TerminalNativeSessionKey): Promise<string | null> => {
    const facts = await options.readNativeSession(key);
    if (!facts) return null;
    try {
      const path = metadataPath(await realpath(options.homePath), facts);
      if (!path) return null;
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        // Check the open descriptor, including ancestor changes, before deciding to read.
        if (await realpath(`/proc/self/fd/${file.fd}`) !== path) return null;
        const state = await file.stat();
        if (!state.isFile() || state.size === 0) return null;
        const length = Math.min(state.size, MAX_TAIL_BYTES);
        const offset = state.size - length;
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        const topic = readTopic(buffer.subarray(0, bytesRead), offset > 0, facts);
        if (!topic) return null;
        const current = await options.readNativeSession(key);
        return current?.nativeSessionId === facts.nativeSessionId && current.harness === facts.harness
          && current.transcriptPath === facts.transcriptPath ? topic : null;
      } finally { await file.close(); }
    } catch (error) {
      if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes(String(error.code))) return null;
      throw error;
    }
  };
}
