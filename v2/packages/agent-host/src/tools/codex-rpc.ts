import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Skill } from "../chat.ts";

const Reply = z.object({
  id: z.union([z.number(), z.string()]),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

export async function codexRequests<T>(
  binary: string,
  cwd: string,
  run: (request: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
  timeoutMs = 15_000,
) {
  const child = spawn(binary, ["app-server"], { cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let next = 1;
  const fail = (error: Error) => {
    for (const entry of waiting.values()) entry.reject(error);
    waiting.clear();
  };
  child.once("error", fail);
  child.once("exit", () => fail(new Error("Codex exited")));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    const reply = Reply.safeParse(raw);
    if (!reply.success || typeof reply.data.id !== "number") return;
    const entry = waiting.get(reply.data.id);
    if (!entry) return;
    waiting.delete(reply.data.id);
    if (reply.data.error) entry.reject(new Error(reply.data.error.message));
    else entry.resolve(reply.data.result);
  });
  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  const timer = setTimeout(() => fail(new Error("Codex timed out")), timeoutMs);
  try {
    await request("initialize", {
      clientInfo: { name: "matrix_agent_host", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    return await run(request);
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill("SIGTERM");
  }
}

const CodexSkill = z.object({
  name: z.string().min(1).max(120),
  path: z.string().min(1).max(4096),
  enabled: z.boolean().optional(),
  description: z.string().nullish(),
  shortDescription: z.string().nullish(),
  scope: z.string().nullish(),
  interface: z.object({ shortDescription: z.string().nullish() }).nullish(),
});
export const CodexSkillsList = z.object({
  data: z.object({ cwd: z.string(), skills: z.unknown().array() }).array(),
});

export function parseCodexSkills(raw: unknown, cwd: string): Skill[] {
  const parsed = CodexSkillsList.safeParse(raw);
  if (!parsed.success) return [];
  const response = parsed.data;
  const entry = response.data.find((candidate) => candidate.cwd === cwd);
  const skills = (entry ? entry.skills : response.data.flatMap((candidate) => candidate.skills)).flatMap((value) => {
    const skill = CodexSkill.safeParse(value);
    return skill.success && skill.data.enabled !== false ? [skill.data] : [];
  });
  return skills.slice(0, 400).map((skill) => ({
    name: skill.name,
    path: skill.path,
    description: (skill.shortDescription ?? skill.interface?.shortDescription ?? skill.description ?? "").slice(0, 500),
    scope: skill.scope === "repo" ? "project" : skill.scope === "system" || skill.scope === "admin" ? "system" : "user",
  }));
}
