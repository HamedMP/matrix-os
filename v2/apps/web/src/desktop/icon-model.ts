import type { DesktopPreferences } from "@mos/contracts";

type Icon = DesktopPreferences["icons"][number];

export const writeIcons = (saved: readonly Icon[], edits: readonly Icon[]) => {
  const byId = new Map(saved.map((icon) => [icon.id, icon]));
  for (const icon of edits) byId.set(icon.id, { ...byId.get(icon.id), ...icon });
  return [...byId.values()];
};

export const folderName = (folders: DesktopPreferences["folders"]) => {
  const base = "Untitled folder";
  const used = new Set(folders.map(({ name }) => name.toLocaleLowerCase()));
  for (let count = 1; count <= folders.length + 1; count++) {
    const name = count === 1 ? base : `${base} ${count}`;
    if (!used.has(name.toLocaleLowerCase())) return name;
  }
  return base;
};
