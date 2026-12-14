const windows = (path: string) => /^[A-Za-z]:[\\/]/.test(path);

const rooted = (path: string) => path === "~" || path.startsWith("~/") || path.startsWith("/") || windows(path);

const lastSeparator = (path: string) => Math.max(path.lastIndexOf("/"), windows(path) ? path.lastIndexOf("\\") : -1);

export const cleanFolderPath = (path: string) => {
  const clean = path.trim();
  if (/^[A-Za-z]:[\\/]+$/.test(clean)) return clean.slice(0, 3);
  return clean.replace(windows(clean) ? /[\\/]+$/ : /\/+$/, "") || (clean.startsWith("/") ? "/" : "");
};

export const joinFolderPath = (folder: string, name: string) => {
  const separator = windows(folder) && folder.includes("\\") ? "\\" : "/";
  return (folder.endsWith(separator) ? folder : folder + separator) + name;
};

export const parentFolder = (path: string): string | null => {
  const clean = cleanFolderPath(path);
  const slash = lastSeparator(clean);
  if (clean === "/" || slash < 0 || (windows(clean) && clean.length === 3)) return null;
  if (slash === 0) return "/";
  return clean.slice(0, windows(clean) && slash === 2 ? 3 : slash);
};

export const folderBasename = (path: string) => {
  const clean = cleanFolderPath(path);
  return clean === "~" ? "" : clean.slice(lastSeparator(clean) + 1);
};

export const typedFolder = (value: string) => {
  const clean = cleanFolderPath(value);
  if (!rooted(clean)) return { path: "~", prefix: value.trim() };
  const parent = parentFolder(clean);
  if (parent === null || clean !== value.trim()) return { path: clean, prefix: "" };
  return { path: parent, prefix: folderBasename(clean) };
};

export const folderTrail = (path: string) => {
  const trail = [path];
  let up = parentFolder(path);
  while (up !== null && up !== "/") {
    trail.unshift(up);
    up = parentFolder(up);
  }
  return trail;
};
