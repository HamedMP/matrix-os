import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { SshTarget, type SshHost } from "@mos/contracts";

const maxFiles = 32;
const maxDepth = 5;
const maxBytes = 512 * 1024;
const maxHosts = 256;

type Reader = {
  readonly read: (file: string) => Promise<string | null>;
  readonly list: (dir: string) => Promise<readonly string[]>;
};

const notFound = (error: unknown) =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

export const diskReader: Reader = {
  read: async (file) => {
    try {
      const text = await readFile(file, "utf8");
      return text.length > maxBytes ? text.slice(0, maxBytes) : text;
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  },
  list: async (dir) => {
    try {
      return (await readdir(dir)).toSorted();
    } catch (error) {
      if (notFound(error)) return [];
      throw error;
    }
  },
};

const tokens = (line: string): [string, string[]] | null => {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const match = /^([A-Za-z]+)\s*(?:=\s*|\s+)(.*)$/.exec(trimmed);
  if (!match) return null;
  const [, key = "", rest = ""] = match;
  const values = [...rest.matchAll(/"([^"]*)"|(\S+)/g)].map((part) => part[1] ?? part[2] ?? "");
  return [key.toLowerCase(), values];
};

const wildcard = (pattern: string) => /[*?!]/.test(pattern);

const globToRegex = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );

const expand = async (reader: Reader, home: string, pattern: string): Promise<string[]> => {
  const full = pattern.startsWith("~/")
    ? path.join(home, pattern.slice(2))
    : path.isAbsolute(pattern)
      ? pattern
      : path.join(home, ".ssh", pattern);
  if (!wildcard(path.basename(full))) return [full];
  const dir = path.dirname(full);
  const match = globToRegex(path.basename(full));
  return (await reader.list(dir)).filter((name) => match.test(name)).map((name) => path.join(dir, name));
};

type Draft = { alias: string; hostName: string | null; user: string | null; port: number | null };

export const readSshHosts = async (home: string, reader: Reader = diskReader) => {
  const hosts = new Map<string, Draft>();
  const seen = new Set<string>();
  let configFound = false;

  const visit = async (file: string, depth: number): Promise<void> => {
    if (depth > maxDepth || seen.size >= maxFiles || seen.has(file)) return;
    seen.add(file);
    const text = await reader.read(file);
    if (text === null) return;
    if (depth === 0) configFound = true;
    let current: Draft[] = [];
    for (const line of text.split(/\r?\n/)) {
      const parsed = tokens(line);
      if (!parsed) continue;
      const [key, values] = parsed;
      if (key === "include") {
        for (const pattern of values)
          for (const next of await expand(reader, home, pattern)) await visit(next, depth + 1);
        continue;
      }
      if (key === "host") {
        current = values
          .filter((alias) => !wildcard(alias) && SshTarget.safeParse(alias).success)
          .map((alias) => {
            const existing = hosts.get(alias);
            if (existing) return existing;
            const draft: Draft = { alias, hostName: null, user: null, port: null };
            if (hosts.size < maxHosts) hosts.set(alias, draft);
            return draft;
          });
        continue;
      }
      if (key === "match") {
        current = [];
        continue;
      }
      const [value] = values;
      if (value === undefined) continue;
      for (const draft of current) {
        if (key === "hostname" && draft.hostName === null) draft.hostName = value.slice(0, 255);
        if (key === "user" && draft.user === null) draft.user = value.slice(0, 64);
        if (key === "port" && draft.port === null) {
          const port = Number(value);
          if (Number.isInteger(port) && port > 0 && port < 65536) draft.port = port;
        }
      }
    }
  };

  await visit(path.join(home, ".ssh", "config"), 0);
  const list: SshHost[] = [...hosts.values()];
  return { hosts: list, configFound };
};
