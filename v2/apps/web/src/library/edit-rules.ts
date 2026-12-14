import { sameLibraryName, type LibraryColor, type LibraryIcon } from "@mos/contracts";

export type Draft = { readonly name: string; readonly icon: LibraryIcon; readonly color: LibraryColor };

export type NameProblem = "empty" | "taken";

type Named = { readonly id: string; readonly name: string };

export const nameProblem = (name: string, taken: readonly Named[], self?: string): NameProblem | null => {
  if (name.trim().length === 0) return "empty";
  return taken.some((other) => other.id !== self && sameLibraryName(other.name, name)) ? "taken" : null;
};

export const takenMessage = "That project name is already taken.";
export const projectNote = "Only the display name and icon change. Folders keep their names.";
