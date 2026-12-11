import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod/v4";
import { StudioCheckoutGitSchema, StudioComputerIdSchema, StudioFolderPathSchema, StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import { SavedSshReadError, type createSavedSshRead, type SavedSshReadSession } from "../local-terminals/saved-ssh-read";
import type { NativeCheckoutBinding } from "./port";
import { SAVED_SSH_PROJECT_COMMAND } from "./saved-ssh-project-command";

export type WithSavedSshProjectRead = ReturnType<typeof createSavedSshRead>;

const MAX_REPLY_BYTES = 2_048;
const Reply = z.object({
  code: z.number().int().nullable(),
  stdout: z.string().max(Math.ceil(MAX_REPLY_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  timed_out: z.boolean(),
  truncated: z.boolean(),
});
const Identity = z.string().max(160).regex(/^\d+:\d+:[^\p{Cc}]+$/u);
const Binding = z.object({ authorityId: z.string().min(1).max(128), bindingId: z.string().min(1).max(128) });
const Path = StudioFolderPathSchema.min(1);

function parseObservation(path: string, value: unknown) {
  const parsed = Reply.safeParse(value);
  if (!parsed.success || parsed.data.timed_out || parsed.data.truncated) throw new StudioProjectCheckoutError("unavailable");
  const { code, stdout } = parsed.data;
  if (code === 11) throw new StudioProjectCheckoutError("not_found");
  if (code === 13 || code === 16) throw new StudioProjectCheckoutError("forbidden");
  if (code === 17) throw new StudioProjectCheckoutError("wrong_target");
  if (code !== 0) throw new StudioProjectCheckoutError("unavailable");

  const bytes = Buffer.from(stdout, "base64");
  if (bytes.length > MAX_REPLY_BYTES) throw new StudioProjectCheckoutError("unavailable");
  let fields: string[];
  try { fields = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\0"); }
  catch (error) {
    if (error instanceof TypeError) throw new StudioProjectCheckoutError("unavailable");
    throw error;
  }
  const [version, confirmedPath, directoryIdentity, proof, status, branch, end] = fields;
  if (version !== "mx-saved-checkout-v2" || fields.length !== 7 || end !== "" || confirmedPath !== path
    || !Identity.safeParse(directoryIdentity).success) throw new StudioProjectCheckoutError("wrong_target");
  if (status !== "not_git" && status !== "unavailable") throw new StudioProjectCheckoutError("unavailable");
  const gitIds = proof ? proof.split("\n") : [];
  if (status === "not_git" ? gitIds.length !== 0 : gitIds.length !== 2 || !gitIds.every((id) => Identity.safeParse(id).success)) {
    throw new StudioProjectCheckoutError("unavailable");
  }
  const git = StudioCheckoutGitSchema.safeParse({
    status, branch: branch || null, ahead: null, behind: null,
  });
  if (!git.success) throw new StudioProjectCheckoutError("unavailable");
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  return {
    path, name: posix.basename(path), git: git.data, directoryIdentity,
    ...(gitIds[0] && gitIds[1] ? { gitDirectoryIdentity: hash(gitIds[0]), worktreeFamily: hash(gitIds[1]) } : {}),
    checkoutIdentity: hash(JSON.stringify([path, directoryIdentity, gitIds])),
  };
}

export function createSavedSshCheckoutBinder(withRead: WithSavedSshProjectRead) {
  async function bindRead<T>(computerId: string, read: (session: SavedSshReadSession) => Promise<T>, signal?: AbortSignal): Promise<T> {
    try { return await withRead(computerId, read, signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof SavedSshReadError)) throw error;
      throw new StudioProjectCheckoutError(error.code === "target_changed" ? "wrong_target" : "unavailable");
    }
  }
  return async (computerId: string, signal?: AbortSignal): Promise<NativeCheckoutBinding | null> => {
    if (!computerId.startsWith("ssh:") || !StudioComputerIdSchema.safeParse(computerId).success) return null;
    const binding = await bindRead(computerId, async (session) => Binding.parse(session), signal);
    return {
      computerId, ...binding,
      async inspect(rawPath, observer) {
        const path = Path.safeParse(rawPath);
        if (!path.success) throw new StudioProjectCheckoutError("invalid_destination");
        const read = () => bindRead(computerId, async (session) => {
          if (session.authorityId !== binding.authorityId || session.bindingId !== binding.bindingId) {
            throw new StudioProjectCheckoutError("wrong_target");
          }
          return parseObservation(path.data, await session.run([
            "/bin/bash", "--noprofile", "--norc", "-p", "-c", SAVED_SSH_PROJECT_COMMAND, "matrix-project-checkout", path.data,
          ]));
        }, observer);
        const observation = await read();
        return { ...observation, async assertCurrent() {
          if ((await read()).checkoutIdentity !== observation.checkoutIdentity) throw new StudioProjectCheckoutError("wrong_target");
        } };
      },
    };
  };
}
