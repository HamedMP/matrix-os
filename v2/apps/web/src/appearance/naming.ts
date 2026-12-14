import type { ThemeDocument } from "@mos/contracts";

const maxId = 64;
const maxName = 40;

export const themeSlug = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxId)
    .replace(/-+$/, "") || "theme";

export const uniqueThemeId = (base: string, taken: ReadonlySet<string>) => {
  const root = themeSlug(base);
  if (!taken.has(root)) return root;
  for (let index = 2; index < 1000; index++) {
    const suffix = `-${index}`;
    const candidate = `${root.slice(0, maxId - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("Too many themes with this name.");
};

export const copyName = (name: string) => {
  const suffix = " copy";
  return `${name.slice(0, maxName - suffix.length).trimEnd()}${suffix}`;
};

export const copyTheme = (source: ThemeDocument, name: string, taken: readonly ThemeDocument[]): ThemeDocument => ({
  ...source,
  id: uniqueThemeId(name, new Set(taken.map((theme) => theme.id))),
  name: name.trim().slice(0, maxName),
});
