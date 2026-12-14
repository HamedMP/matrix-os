import { repositoryAction } from "./repository.ts";
import type { Orchestrator } from "../orchestration/Orchestrator.ts";
import { TurnId } from "../chat.ts";
import { open, opendir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { WorkspaceRequest, WorkspaceReply } from "../chat.ts";
import { HostError } from "./errors.ts";
import { expandFolder, resolveFolder } from "./cwd.ts";

export async function workspace(raw: unknown, host?: Orchestrator) {
  const input = WorkspaceRequest.parse(raw);
  if (input.action === "restore") {
    if (!host) throw new HostError("Chat host unavailable.");
    await host.restore(input.sessionId, TurnId.parse(input.turnId));
    return { action: input.action };
  }
  const cwd = await realpath(await resolveFolder(input.cwd));
  if (input.action === "repo" || input.action === "git") {
    if (!host) throw new HostError("Chat host unavailable.");
    return repositoryAction(host, cwd, input);
  }
  if (input.action === "resolve") return WorkspaceReply.parse({ action: input.action, cwd });
  const path = await realpath(expandFolder(input.path));
  const child = relative(cwd, path);
  if (child.startsWith("../") || child === ".." || isAbsolute(child))
    throw new HostError("Choose a path inside the chat folder.");
  if (input.action === "list") return list(path, input.cursor);
  const unavailable = new HostError("Choose a text file under 256 KB in the chat folder.");
  if (!child) throw unavailable;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256 * 1024) throw unavailable;
    const data = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(data);
    if (bytesRead !== stat.size || data.includes(0)) throw unavailable;
    return WorkspaceReply.parse({ action: input.action, text: data.toString("utf8") });
  } finally {
    await file.close();
  }
}

async function list(path: string, start = 0) {
  const entries = [];
  let scanned = 0;
  for await (const entry of await opendir(path)) {
    if (++scanned > 50000) throw new HostError("This folder is too large to browse.");
    if (entry.name.startsWith(".") || (!entry.isFile() && !entry.isDirectory())) continue;
    const full = join(path, entry.name);
    if (full.length > 4096 || full.trimEnd() !== full || full.includes("\uFFFD")) continue;
    entries.push({ name: entry.name, path: full, kind: entry.isDirectory() ? "folder" : "file" });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
  const end = start + 100;
  return WorkspaceReply.parse({
    action: "list",
    entries: entries.slice(start, end),
    nextCursor: end < entries.length ? end : null,
  });
}
