import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Skill } from "../chat.ts";

const maxSkills = 1000;

function frontmatter(text: string) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const fields = new Map<string, string>();
  for (const line of block.split(/\r?\n/)) {
    const match = /^([a-zA-Z_-]+):\s*(.*)$/.exec(line);
    if (!match?.[1]) continue;
    fields.set(match[1], (match[2] ?? "").replace(/^(["'])(.*)\1$/, "$2").trim());
  }
  return fields;
}

function absent(error: unknown) {
  return error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES"].includes(String(error.code));
}

async function scan(directory: string, scope: Skill["scope"]): Promise<Skill[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (absent(error)) return [];
    throw error;
  }
  const skills = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .slice(0, maxSkills)
      .map(async (entry): Promise<Skill | null> => {
        const path = join(directory, entry.name, "SKILL.md");
        try {
          const fields = frontmatter(await readFile(path, "utf8"));
          const name = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,119}$/.test(entry.name) ? entry.name : null;
          if (!name) return null;
          return { name, description: (fields.get("description") ?? "").slice(0, 500), scope, path };
        } catch (error) {
          if (absent(error)) return null;
          throw error;
        }
      }),
  );
  return skills.filter((skill) => skill !== null);
}

export async function claudeSkills(cwd: string, env = process.env): Promise<Skill[]> {
  const config = env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), ".claude");
  const lists = await Promise.all([
    scan(join(config, "skills"), "user"),
    scan(join(cwd, ".claude", "skills"), "project"),
  ]);
  const byName = new Map<string, Skill>();
  for (const skill of lists.flat()) if (!byName.has(skill.name)) byName.set(skill.name, skill);
  return [...byName.values()].slice(0, maxSkills);
}
