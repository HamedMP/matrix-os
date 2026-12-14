import { createContext } from "react";

export const libraryRailPages = { files: "Files", apps: "Apps", brain: "Brain", rabbits: "Rabbits", team: "Team", settings: "Settings" } as const;
export type LibraryRailPage = keyof typeof libraryRailPages;
export const LibraryRailPageContext = createContext<{ visible: boolean; reveal: () => void } | null>(null);

export function focusLibraryRabbitSearch() {
  document.getElementById("st-lib-rabbit-search")?.focus();
}

export function libraryRailPage(id: string | null | undefined): LibraryRailPage | undefined {
  return id && Object.hasOwn(libraryRailPages, id) ? id as LibraryRailPage : undefined;
}

export function libraryBuiltinRail(path: string | undefined): LibraryRailPage | undefined {
  if (path === "__file-browser__") return "files";
  return path?.startsWith("__") && path.endsWith("__") ? libraryRailPage(path.slice(2, -2)) : undefined;
}
