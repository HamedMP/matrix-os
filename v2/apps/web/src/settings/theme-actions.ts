import { fitsThemeSize, type ThemeDocument } from "@mos/contracts";

import { themeStore } from "../appearance/apply";
import { importTheme } from "../appearance/json";
import { copyName, copyTheme } from "../appearance/naming";
import { presets } from "../appearance/presets";

export type Notice = { readonly tone: "info" | "error"; readonly text: string };

const allThemes = () => [...presets, ...themeStore.getSnapshot().userThemes];

const saveCopy = (source: ThemeDocument, name: string): Notice => {
  const copy = copyTheme(source, name, allThemes());
  themeStore.save(copy);
  themeStore.select(copy.id);
  return { tone: "info", text: `Created “${copy.name}”. It is yours to change or remove.` };
};

export const duplicateTheme = (id: string): Notice => {
  const source = allThemes().find((theme) => theme.id === id);
  if (!source) return { tone: "error", text: "That theme is no longer available." };
  return saveCopy(source, copyName(source.name));
};

export const createTheme = (name: string): Notice => {
  const trimmed = name.trim();
  if (!trimmed) return { tone: "error", text: "Give the theme a name." };
  return saveCopy(themeStore.current(), trimmed);
};

const readFile = async (file: File) => {
  try {
    return await file.text();
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
};

export const importThemeFile = async (file: File): Promise<Notice> => {
  if (file.size > 16 * 1024) return { tone: "error", text: "Theme files must be 16 KB or smaller." };
  const source = await readFile(file);
  if (source === null) return { tone: "error", text: "Matrix could not read that file." };
  if (!fitsThemeSize(source)) return { tone: "error", text: "Theme files must be 16 KB or smaller." };
  const result = importTheme(source);
  if ("error" in result) return { tone: "error", text: `${file.name}: ${result.error}` };
  const { theme } = result;
  if (presets.some((preset) => preset.id === theme.id)) {
    return {
      tone: "error",
      text: `${file.name}: “${theme.id}” is a built-in theme id. Change the id and import again.`,
    };
  }
  const replaced = themeStore.getSnapshot().userThemes.some((entry) => entry.id === theme.id);
  themeStore.save(theme);
  themeStore.select(theme.id);
  return { tone: "info", text: replaced ? `Updated “${theme.name}”.` : `Imported “${theme.name}”.` };
};

export const removeTheme = (id: string) => {
  const snapshot = themeStore.getSnapshot();
  const theme = snapshot.userThemes.find((entry) => entry.id === id);
  if (!theme) return null;
  const wasSelected = snapshot.selectedId === id;
  themeStore.remove(id);
  return () => {
    themeStore.save(theme);
    if (wasSelected) themeStore.select(theme.id);
  };
};
