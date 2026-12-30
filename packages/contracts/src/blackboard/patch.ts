/**
 * RFC 6902 JSON Patch (add, remove, replace) with an exact inverse, so every
 * change can be undone (spec 2797 → "Every change is a revision"). The gateway
 * stores ops and inverse ops; the shell applies the same ops to drafts.
 * All-or-nothing: the input is never mutated, and a failing op throws before
 * anything is returned.
 */
import { z } from "zod/v4";
import { BLACKBOARD_LIMITS } from "#blackboard/limits";

export type JsonPatchOp =
  | { op: "add"; path: string; value: unknown }
  | { op: "replace"; path: string; value: unknown }
  | { op: "remove"; path: string };

const PathSchema = z.string().max(512).regex(/^(\/[^/]*)*$/, "Paths are JSON pointers");

export const JsonPatchOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), path: PathSchema, value: z.unknown() }),
  z.strictObject({ op: z.literal("replace"), path: PathSchema, value: z.unknown() }),
  z.strictObject({ op: z.literal("remove"), path: PathSchema }),
]);

export const JsonPatchSchema = z.array(JsonPatchOpSchema).max(BLACKBOARD_LIMITS.maxPatchOps);

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

function tokens(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/")) throw new PatchError("Paths must start with /");
  return path
    .slice(1)
    .split("/")
    .map((token) => {
      const key = token.replace(/~1/g, "/").replace(/~0/g, "~");
      if (FORBIDDEN.has(key)) throw new PatchError("That key is not allowed");
      return key;
    });
}

type Container = Record<string, unknown> | unknown[];

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

function child(container: Container, key: string): unknown {
  if (Array.isArray(container)) {
    if (!/^\d+$/.test(key)) throw new PatchError("Array index expected");
    return container[Number(key)];
  }
  return Object.hasOwn(container, key) ? container[key] : undefined;
}

function parentOf(document: unknown, keys: string[]): Container {
  let current = document;
  for (const key of keys.slice(0, -1)) {
    if (!isContainer(current)) throw new PatchError("Path does not exist");
    current = child(current, key);
  }
  if (!isContainer(current)) throw new PatchError("Path does not exist");
  return current;
}

function arrayIndex(array: unknown[], key: string, forInsert: boolean): number {
  if (forInsert && key === "-") return array.length;
  if (!/^\d+$/.test(key)) throw new PatchError("Array index expected");
  const index = Number(key);
  const max = forInsert ? array.length : array.length - 1;
  if (index > max) throw new PatchError("Array index out of range");
  return index;
}

function escape(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

function pointer(keys: string[]): string {
  return keys.map((key) => `/${escape(key)}`).join("");
}

/** Applies `ops` to a copy of `document` and returns it with the ops that undo them. */
export function applyPatchWithInverse<T>(document: T, ops: readonly JsonPatchOp[]): { document: T; inverse: JsonPatchOp[] } {
  if (ops.length > BLACKBOARD_LIMITS.maxPatchOps) throw new PatchError("Too many patch operations");
  let working: unknown = structuredClone(document);
  const inverse: JsonPatchOp[] = [];

  for (const op of ops) {
    const keys = tokens(op.path);
    if (keys.length === 0) {
      if (op.op === "remove") throw new PatchError("The root cannot be removed");
      inverse.unshift({ op: "replace", path: "", value: working });
      working = structuredClone(op.value);
      continue;
    }
    const parent = parentOf(working, keys);
    const key = keys[keys.length - 1]!;

    if (Array.isArray(parent)) {
      if (op.op === "add") {
        const index = arrayIndex(parent, key, true);
        parent.splice(index, 0, structuredClone(op.value));
        inverse.unshift({ op: "remove", path: pointer([...keys.slice(0, -1), String(index)]) });
      } else if (op.op === "remove") {
        const index = arrayIndex(parent, key, false);
        const [old] = parent.splice(index, 1);
        inverse.unshift({ op: "add", path: op.path, value: old });
      } else {
        const index = arrayIndex(parent, key, false);
        inverse.unshift({ op: "replace", path: op.path, value: parent[index] });
        parent[index] = structuredClone(op.value);
      }
      continue;
    }

    const exists = Object.hasOwn(parent, key);
    if (op.op === "add") {
      inverse.unshift(exists ? { op: "replace", path: op.path, value: parent[key] } : { op: "remove", path: op.path });
      parent[key] = structuredClone(op.value);
    } else if (op.op === "remove") {
      if (!exists) throw new PatchError("Path does not exist");
      inverse.unshift({ op: "add", path: op.path, value: parent[key] });
      delete parent[key];
    } else {
      if (!exists) throw new PatchError("Path does not exist");
      inverse.unshift({ op: "replace", path: op.path, value: parent[key] });
      parent[key] = structuredClone(op.value);
    }
  }
  return { document: working as T, inverse };
}
