import { repositoryAction } from "./repository.ts";
import type { Orchestrator } from "../orchestration/Orchestrator.ts";
import { TurnId } from "../chat.ts";
import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { relative, isAbsolute } from "node:path";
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
  const unavailable = new HostError("Choose a text file under 256 KB in the chat folder.");
  if (!child || child.startsWith("../") || child === ".." || isAbsolute(child)) throw unavailable;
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
