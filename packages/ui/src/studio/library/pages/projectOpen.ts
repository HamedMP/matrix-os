export interface ProjectLocation {
  computerId: string;
  path: string;
}
export interface KnownProjectLocation extends ProjectLocation {
  projectId: string;
  checkoutId?: string;
}

export function activeMachine(computers: readonly { id: string; ready: boolean }[], candidates: readonly (string | undefined)[]) {
  return candidates.find((id) => computers.some((computer) => computer.id === id && computer.ready))
    ?? computers.find((computer) => computer.ready)?.id;
}

export function destinationPath(base: string, input: string) {
  const raw = input.trim();
  const absolute = raw === "~" || raw.startsWith("~/") || raw.startsWith("/") || /^[A-Za-z]:[\\/]/.test(raw);
  if (!absolute && !base.startsWith("/") && !base.startsWith("~") && !/^[A-Za-z]:[\\/]/.test(base)) {
    return destinationPath("~", `${base}/${raw}`);
  }
  const value = (absolute ? raw : `${base}/${raw}`).replaceAll("\\", "/");
  const prefix = value.startsWith("~") ? "~" : value.match(/^[A-Za-z]:/)?.[0] ?? "";
  const parts: string[] = [];
  for (const segment of value.slice(prefix.length).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return prefix === "~" && !parts.length ? "~" : prefix + "/" + parts.join("/");
}

export function identify(locations: readonly KnownProjectLocation[], computerId: string, path: string) {
  const normalized = destinationPath("~", path);
  const known = locations.find((entry) => entry.computerId === computerId && destinationPath("~", entry.path) === normalized);
  return known ? { projectId: known.projectId, ...(known.checkoutId ? { checkoutId: known.checkoutId } : {}) } : undefined;
}

export function addFolder<T extends ProjectLocation>(
  computers: readonly { id: string; ready: boolean }[],
  existing: readonly KnownProjectLocation[],
  name: string,
  locations: readonly T[],
) {
  const title = name.trim();
  if (!title || !locations.length || new Set(locations.map(({ computerId }) => computerId)).size !== locations.length) {
    throw new Error("Choose a project name and one location per computer.");
  }
  for (const { computerId, path } of locations) {
    if (!computers.some((computer) => computer.id === computerId && computer.ready)
      || !/^(?:~\/|\/|[A-Za-z]:\/)/.test(path) || path === "/" || /\p{Cc}/u.test(path)) {
      throw new Error("Choose a folder on a connected computer.");
    }
    if (identify(existing, computerId, path)) throw new Error("This folder is already in Studio.");
  }
  return { title, locations };
}

type OpenResult = { kind: "folder"; path: string } | { kind: "file"; path: string; text: string } | { error: string };
export type OpenTargetReader = (computerId: string, path: string) => Promise<OpenResult>;

export async function openRequest(
  locations: readonly KnownProjectLocation[],
  current: ProjectLocation,
  command: string,
  read: OpenTargetReader,
) {
  if (!/^matrix\s+open(?:\s|$)/.test(command)) return undefined;
  const input = command.replace(/^matrix\s+open\s*/, "").trim() || ".";
  const name = input.match(/^"([^"]+)"$|^'([^']+)'$|^([^\s"';&|<>]+)$/)?.slice(1).find(Boolean);
  if (!name || /\p{Cc}/u.test(name)) return { error: 'Use matrix open "path with spaces".' };
  const path = destinationPath(current.path, name);
  const known = identify(locations, current.computerId, path);
  if (known) return { kind: "folder" as const, path, computerId: current.computerId, ...known };
  return { ...await read(current.computerId, path), computerId: current.computerId };
}
