import { workspace } from "./workspace.ts";
import { z } from "zod";
import {
  ComputerId,
  FollowUpRequest,
  FolderPath,
  HarnessKind,
  ListSessions,
  ReadAttachment,
  ReadDiff,
  SearchFiles,
  UploadAttachment,
} from "../chat.ts";
import type { Orchestrator } from "../orchestration/Orchestrator.ts";
import { harnesses } from "../provider/probe.ts";
import { harnessCommands } from "./commands.ts";
import { resolveFolder } from "./cwd.ts";
import { readDiff } from "./diff.ts";
import { searchFiles } from "./files.ts";

const local = ComputerId.parse("cmp_local");
const Commands = z.strictObject({ harness: HarnessKind, cwd: FolderPath.nullable() });

export type Route = (params: unknown) => Promise<unknown>;

export function toolRoutes(host: Orchestrator): Readonly<Record<string, Route>> {
  return {
    followUp: async (params) => host.followUp(FollowUpRequest.parse(params)),
    workspace: async (params) => workspace(params, host),
    harnesses: async (params) => {
      const { computerId } = z.object({ computerId: ComputerId.default(local) }).parse(params ?? {});
      return harnesses(computerId);
    },
    listSessions: async (params) => host.sink.sessions(ListSessions.parse(params).computerId),
    uploadAttachment: async (params) => host.attachments.save(UploadAttachment.parse(params)),
    readAttachment: async (params) => host.attachments.read(ReadAttachment.parse(params).id),
    commands: async (params) => {
      const { harness, cwd } = Commands.parse(params);
      return harnessCommands(harness, await resolveFolder(cwd));
    },
    searchFiles: async (params) => {
      const { cwd, query } = SearchFiles.parse(params);
      return searchFiles(await resolveFolder(cwd), query);
    },
    readDiff: async (params) => readDiff(await resolveFolder(ReadDiff.parse(params).cwd)),
  };
}
