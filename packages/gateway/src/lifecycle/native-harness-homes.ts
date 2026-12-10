import { lstat, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, isAbsolute, parse } from "node:path";

export type NativeHarnessHomes = Readonly<{ native: string; managed: string }>;
export type HarnessHomeSelection =
  | { state: "legacy" }
  | { state: "unavailable" }
  | { state: "ready"; home: string; revision: number };
export interface HarnessHomeRuntime { resolve(): Promise<HarnessHomeSelection>; }
type Environ = Readonly<Record<string, string | undefined>>;
type Account = { uid: number; homedir: string };
const invalidPath = (path: string) => !isAbsolute(path) || path === parse(path).root || /[\u0000-\u001f]/u.test(path);

function effectiveAccount(): Account {
  const account = userInfo();
  const effectiveUid = process.geteuid?.();
  return { uid: effectiveUid === account.uid ? account.uid : -1, homedir: account.homedir };
}

async function trustedParents(path: string, uid: number): Promise<boolean> {
  const systemUid = (await lstat(parse(path).root)).uid;
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const info = await lstat(parent);
    if (!info.isDirectory() || (info.uid !== uid && info.uid !== systemUid)) return false;
    const stickySystemDirectory = info.uid === systemUid && (info.mode & 0o1000) !== 0;
    if ((info.mode & 0o022) !== 0 && !stickySystemDirectory) return false;
    if (parent === dirname(parent)) return true;
  }
}

/** Read the private supervisor pair only. An inherited HOME never supplies authority. */
export async function readNativeHarnessHomes(env: Environ, accountFor = effectiveAccount): Promise<NativeHarnessHomes | null> {
  const nativePath = env.MATRIX_NATIVE_HARNESS_HOME;
  const managedPath = env.MATRIX_MANAGED_HARNESS_HOME;
  if (!nativePath || !managedPath || invalidPath(nativePath) || invalidPath(managedPath)) return null;
  try {
    const account = accountFor();
    if (account.uid <= 0 || invalidPath(account.homedir)) return null;
    const native = await realpath(account.homedir);
    const managed = await realpath(managedPath);
    if (invalidPath(native) || invalidPath(managed) || native === managed || nativePath !== native || managedPath !== managed) return null;
    const [nativeInfo, managedInfo] = await Promise.all([lstat(native), lstat(managed)]);
    if (!nativeInfo.isDirectory() || nativeInfo.uid !== account.uid || (nativeInfo.mode & 0o022) !== 0
      || !managedInfo.isDirectory() || managedInfo.uid !== account.uid || (managedInfo.mode & 0o777) !== 0o700) return null;
    const [nativeTrusted, managedTrusted] = await Promise.all([
      trustedParents(native, account.uid), trustedParents(managed, account.uid),
    ]);
    return nativeTrusted && managedTrusted ? { native, managed } : null;
  } catch (error: unknown) {
    console.warn("[harness-home] Native capability unavailable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
