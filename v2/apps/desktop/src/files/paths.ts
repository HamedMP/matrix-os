import { realpath } from "node:fs/promises";
import path from "node:path";
import type { FileErrorCode } from "@mos/contracts";

export class FileError extends Error {
  readonly code: FileErrorCode;

  constructor(code: FileErrorCode) {
    super(code);
    this.code = code;
  }
}

const errnoCodes: Readonly<Record<string, FileErrorCode>> = {
  ENOENT: "not-found",
  ENOTDIR: "not-found",
  EACCES: "not-allowed",
  EPERM: "not-allowed",
  ELOOP: "not-allowed",
  EISDIR: "not-a-file",
  EFBIG: "too-large",
};

const errnoOf = (error: Error): string | undefined =>
  "code" in error && typeof error.code === "string" ? error.code : undefined;

export const fileErrorCode = (error: unknown): FileErrorCode | undefined => {
  if (error instanceof FileError) return error.code;
  if (!(error instanceof Error)) return undefined;
  const errno = errnoOf(error);
  return errno === undefined ? undefined : errnoCodes[errno];
};

export const asFileError = (error: unknown): FileError => {
  if (error instanceof FileError) return error;
  const code = fileErrorCode(error);
  if (code === undefined) throw error;
  return new FileError(code);
};

export type Home = { readonly lexical: string; readonly real: string };

export const createHome = async (dir: string): Promise<Home> => ({
  lexical: path.resolve(dir),
  real: await realpath(dir),
});

export const isInside = (root: string, target: string) =>
  target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

const insideHome = (home: Home, target: string) => isInside(home.lexical, target) || isInside(home.real, target);

export const lexicalPath = (home: Home, input: string): string => {
  let absolute: string;
  if (input === "~") absolute = home.lexical;
  else if (input.startsWith("~/")) absolute = path.join(home.lexical, ...input.slice(2).split("/"));
  else if (path.isAbsolute(input)) absolute = input;
  else throw new FileError("invalid");
  const resolved = path.resolve(absolute);
  if (!insideHome(home, resolved)) throw new FileError("not-allowed");
  return resolved;
};

export const realPathInside = async (home: Home, lexical: string): Promise<string> => {
  let real: string;
  try {
    real = await realpath(lexical);
  } catch (error) {
    throw asFileError(error);
  }
  if (!isInside(home.real, real)) throw new FileError("not-allowed");
  return real;
};

export const resolveInsideHome = async (home: Home, input: string) => {
  const lexical = lexicalPath(home, input);
  return { lexical, real: await realPathInside(home, lexical) };
};

export const toHomePath = (home: Home, lexical: string): string => {
  const base = isInside(home.lexical, lexical) ? home.lexical : home.real;
  const relative = path.relative(base, lexical);
  return relative === "" ? "~" : `~/${relative.split(path.sep).join("/")}`;
};
