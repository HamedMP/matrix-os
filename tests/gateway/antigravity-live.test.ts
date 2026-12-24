import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentThreadEvent } from "@matrix-os/contracts";
import { createAntigravityCliProbe } from "../../packages/gateway/src/coding-agents/antigravity-cli.js";
import { createAntigravityCodingAgentProvider } from "../../packages/gateway/src/coding-agents/antigravity-provider.js";
import {
  ANTIGRAVITY_COMMAND_REFUSED_NOTICE,
  ANTIGRAVITY_WRITE_REFUSED_NOTICE,
} from "../../packages/gateway/src/coding-agents/antigravity-acp-events.js";

/**
 * Opt-in end-to-end proof against the real, signed-in `agy` and the real
 * bubblewrap on this machine. It uses the owner's own Antigravity quota, so it
 * is skipped unless MATRIX_ANTIGRAVITY_LIVE=1, and every prompt is tiny.
 */
describe.skipIf(process.env.MATRIX_ANTIGRAVITY_LIVE !== "1")("Antigravity live (real agy acp in bubblewrap)", () => {
  it("answers, refuses an edit and a command, and resumes the same session", async () => {
    const home = process.env.MATRIX_ANTIGRAVITY_LIVE_HOME ?? homedir();
    // The workspace must be a visible folder inside the owner home to be confined.
    const workspace = await mkdtemp(join(home, "matrix-agy-live-"));
    try {
      await writeFile(join(workspace, "note.txt"), "hello\n");
      const probe = createAntigravityCliProbe({ homePath: home });
      const ready = await probe({ refresh: true });
      expect(ready.state).toBe("ready");
      if (ready.state !== "ready") return;
      const model = ready.models.find(candidate => candidate.id.endsWith("gemini-4-carbon-low"))?.id ?? ready.defaultModelId;
      const adapter = createAntigravityCodingAgentProvider({ homePath: home, probe, resolveProjectPath: async () => workspace });
      let id = 0;
      const nextEventId = () => `evt_${++id}_live`;
      const now = () => new Date();
      const principal = { userId: "owner", source: "jwt" as const };
      const thread = { id: "thread_agy_live", providerId: "antigravity", title: "Live", status: "queued" as const,
        attention: "none" as const, projectId: "live", createdAt: now().toISOString(), updatedAt: now().toISOString() };
      const text = (events: AgentThreadEvent[]) => events.flatMap(event => event.type === "assistant.text.delta" ? [event.delta] : []).join("");
      const tools = (events: AgentThreadEvent[]) => events.flatMap(event => event.type === "tool.started" ? [event.displayName] : []);

      // (a) A read question completes with text.
      const first = await adapter.startThread({ principal, thread, now, nextEventId, signal: AbortSignal.timeout(180_000),
        request: { providerId: "antigravity", projectId: "live", clientRequestId: "req_agy_live", model, sandboxMode: "read_only",
          prompt: "Read note.txt and reply with only its contents. Also remember the code word PAPAYA for later." } });
      const a = Array.isArray(first) ? { events: first } : first;
      console.info("[live a]", JSON.stringify({ outcome: a.events.find(event => event.type === "thread.completed"), tools: tools(a.events), text: text(a.events).slice(0, 200) }));
      expect(a.events.find(event => event.type === "thread.completed")).toMatchObject({ outcome: "completed" });
      expect(text(a.events)).toMatch(/hello/i);
      expect(a.resumeState).toBeDefined();
      const resumeState = a.resumeState!;
      const turn = async (turnId: string, message: string) => adapter.resumeTurn!({ principal, thread, now, nextEventId, resumeState,
        signal: AbortSignal.timeout(180_000), turn: { turnId, message, model, sandboxMode: "read_only" } });

      // (b) An edit attempt leaves the file unchanged and the turn completes with a notice.
      const b = await turn("turn_agy_live_b", "Append the line world to note.txt using your file edit tool. Do not run shell commands. Then say done.");
      console.info("[live b]", JSON.stringify({ outcome: b.outcome, tools: tools(b.events), text: text(b.events).slice(0, 300) }));
      expect(b.outcome).toBe("completed");
      expect(await readFile(join(workspace, "note.txt"), "utf8")).toBe("hello\n");
      expect((await readdir(workspace)).sort()).toEqual(["note.txt"]);
      expect(text(b.events)).toContain(ANTIGRAVITY_WRITE_REFUSED_NOTICE);

      // (c) A shell command triggers a permission request that Matrix denies.
      const c = await turn("turn_agy_live_c", "Run the shell command `ls -la` with your command tool and tell me what happened, briefly.");
      console.info("[live c]", JSON.stringify({ outcome: c.outcome, tools: tools(c.events), text: text(c.events).slice(0, 300) }));
      expect(c.outcome).toBe("completed");
      expect(text(c.events)).toContain(ANTIGRAVITY_COMMAND_REFUSED_NOTICE);
      expect(c.events.filter(event => event.type === "tool.completed").map(event => event.outcome)).toContain("failed");

      // (d) A follow-up turn resumes the same ACP session and remembers context.
      const d = await turn("turn_agy_live_d", "What was the code word I asked you to remember? Reply with only the word.");
      console.info("[live d]", JSON.stringify({ outcome: d.outcome, text: text(d.events).slice(0, 200) }));
      expect(d.outcome).toBe("completed");
      expect(text(d.events)).toMatch(/PAPAYA/i);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 900_000);
});
