import type { FileEntry } from "@mos/contracts";
import { beforeEach, expect, it } from "vite-plus/test";

import {
  cachedResult,
  cacheLimits,
  clearCache,
  forgetPaths,
  generationOf,
  invalidate,
  knownEntry,
  rememberEntries,
  storeResult,
} from "./query-cache";

const ok = (value: number) => ({ ok: true, value }) as const;
const entry = (path: string): FileEntry => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  kind: "file",
  size: 1,
  modifiedAt: "2026-12-14T00:00:00.000Z",
});

beforeEach(clearCache);

it("keeps the last listing so going back shows it at once while it revalidates", () => {
  storeResult("list:~/a", ok(1));
  invalidate(["list:~/a"]);
  expect(cachedResult("list:~/a")).toEqual(ok(1));
  expect(generationOf("list:~/a")).toBe(1);
});

it("evicts the least recently stored listing past the cap", () => {
  for (let index = 0; index <= cacheLimits.queries; index++) storeResult(`list:~/f${index}`, ok(index));
  expect(cachedResult("list:~/f0")).toBeUndefined();
  expect(cachedResult(`list:~/f${cacheLimits.queries}`)).toEqual(ok(cacheLimits.queries));
});

it("bounds the entries it remembers for instant navigation", () => {
  rememberEntries(Array.from({ length: cacheLimits.entries + 5 }, (_, index) => entry(`~/e${index}`)));
  expect(knownEntry("~/e0")).toBeUndefined();
  expect(knownEntry(`~/e${cacheLimits.entries + 4}`)?.name).toBe(`e${cacheLimits.entries + 4}`);
});

it("forgets a moved or trashed path and everything inside it", () => {
  storeResult("list:~/docs", ok(1));
  storeResult("list:~/docs/guides", ok(2));
  storeResult("list:~/docs-old", ok(3));
  rememberEntries([entry("~/docs")]);
  forgetPaths(["~/docs"]);
  expect(cachedResult("list:~/docs")).toBeUndefined();
  expect(cachedResult("list:~/docs/guides")).toBeUndefined();
  expect(cachedResult("list:~/docs-old")).toEqual(ok(3));
  expect(knownEntry("~/docs")).toBeUndefined();
});
