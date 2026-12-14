import { ComputerId, FilePath } from "@mos/contracts";

export const homePath = "~";

// Tabs, drafts, history and cache keys must distinguish identical paths on different computers.
export const locatedPath = (id: ComputerId | undefined, path: string) => (id ? `//${id}/${path}` : path);
export const computerOf = (path: string) => {
  if (!path.startsWith("//")) return undefined;
  const parsed = ComputerId.safeParse(path.split("/", 4)[2]);
  return parsed.success ? parsed.data : undefined;
};
export const plainPath = (path: string) => {
  const id = computerOf(path);
  return id ? path.slice(id.length + 3) : path;
};

export const parentOf = (path: string): string | null => {
  if (plainPath(path) === homePath) return null;
  const cut = path.lastIndexOf("/");
  if (cut <= 0) return path.startsWith("~") || path === "/" ? null : "/";
  const parent = path.slice(0, cut);
  return parent === "" ? "/" : parent;
};

export const childOf = (folder: string, name: string) => (folder.endsWith("/") ? folder + name : `${folder}/${name}`);

export type PathCrumb = { readonly path: string; readonly label: string };

export const crumbsFor = (path: string): PathCrumb[] => {
  const id = computerOf(path);
  if (id) return crumbsFor(plainPath(path)).map((crumb) => ({ ...crumb, path: locatedPath(id, crumb.path) }));
  if (!path.startsWith(homePath)) return [{ path, label: path }];
  const parts = path === homePath ? [] : path.slice(2).split("/").filter(Boolean);
  const crumbs: PathCrumb[] = [{ path: homePath, label: "Home" }];
  let at = homePath;
  for (const part of parts) {
    at = `${at}/${part}`;
    crumbs.push({ path: at, label: part });
  }
  return crumbs;
};

export const parsePath = (value: unknown): string | undefined => {
  const parsed = FilePath.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

let lastPath: string | undefined;

export const rememberFilesPath = (path: string) => {
  lastPath = path;
};

export const lastFilesPath = () => lastPath;
