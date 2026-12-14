import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

import { asFileError, FileError, isInside, lexicalPath, type Home } from "./paths.ts";

export type Place = { readonly lexical: string; readonly real: string };

const realFolder = async (home: Home, lexical: string): Promise<string> => {
  let real: string;
  try {
    real = await realpath(lexical);
  } catch (error) {
    throw asFileError(error);
  }
  if (!isInside(home.real, real)) throw new FileError("not-allowed");
  return real;
};

export const checkName = (name: string, platform: NodeJS.Platform) => {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\0")) {
    throw new FileError("invalid");
  }
  if (platform === "win32" && /[\\:*?"<>|]/.test(name)) throw new FileError("invalid");
};

export const folderInside = async (home: Home, input: string): Promise<Place> => {
  const lexical = lexicalPath(home, input);
  const real = await realFolder(home, lexical);
  const stats = await lstat(real).catch((error: unknown) => {
    throw asFileError(error);
  });
  if (!stats.isDirectory()) throw new FileError("not-a-folder");
  return { lexical, real };
};

export const entryInside = async (home: Home, input: string): Promise<Place> => {
  const lexical = lexicalPath(home, input);
  if (lexical === home.lexical || lexical === home.real) throw new FileError("not-allowed");
  const parent = await realFolder(home, path.dirname(lexical));
  const real = path.join(parent, path.basename(lexical));
  if (real === home.real) throw new FileError("not-allowed");
  await lstat(real).catch((error: unknown) => {
    throw asFileError(error);
  });
  return { lexical, real };
};

export const childPlace = (folder: Place, name: string): Place => ({
  lexical: path.join(folder.lexical, name),
  real: path.join(folder.real, name),
});

const splitName = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot) } : { stem: name, extension: "" };
};

export const candidateNames = function* (name: string, suffix: "" | " copy", limit = 500) {
  const { stem, extension } = splitName(name);
  if (suffix === "") yield name;
  else yield `${stem}${suffix}${extension}`;
  for (let index = 2; index <= limit; index++) yield `${stem}${suffix} ${index}${extension}`;
};

export const isExists = (error: unknown) =>
  error instanceof Error && "code" in error && (error.code === "EEXIST" || error.code === "ENOTEMPTY");
