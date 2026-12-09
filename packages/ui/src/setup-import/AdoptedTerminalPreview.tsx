import { useState } from "react";
import { AdoptedTerminalHeader } from "./AdoptedTerminalHeader.js";

/** Section 87.9 gallery fixture. No terminal transport or process is opened. */
export function AdoptedTerminalPreview() {
  const [state, setState] = useState<"attached" | "working" | "detached">("attached");
  const sessionId = "fixture-fix-billing";
  return (
    <section aria-label="Imported billing terminal" className="cx-card" style={{ padding: 0, gap: 0, overflow: "hidden", minHeight: 320 }}>
      {state === "detached" ? <p role="status">Detached. The tmux session is still running.</p> : (
        <>
          <AdoptedTerminalHeader sessionId={sessionId} binding={{
            sessionId, multiplexer: "tmux", computerName: "This Mac", cwd: "~/projects/billing-api",
            onMove: () => setState("working"), onDetach: () => setState("detached"),
          }} />
          <pre style={{ margin: 0, padding: "var(--studio-space-4)", whiteSpace: "pre-wrap", font: "var(--studio-text-mono-13)" }}>
            <span style={{ color: "var(--studio-term-cyan)" }}>claude-code · session 8f4a21c · worktree feat/retry-ledger</span>{"\n"}
            <span style={{ color: "var(--studio-term-green)" }}>▶ Running vitest packages/billing/retry.test.ts (14/14 passing)…</span>{"\n"}
            {"  ✓ idempotent retry preserves ledger lock (42 ms)\n  ✓ stale worker lease expires cleanly after 60 s (18 ms)\n  ✓ capacity reporter emits 15 s headroom sample (9 ms)"}
            {"\n\n"}<span style={{ color: "var(--studio-term-yellow)" }}>Attached to local tmux — nothing restarted.</span>{"\n"}
            <span style={{ color: "var(--studio-text-muted)" }}>Move engine hands off into herdr-core.</span>
          </pre>
          {state === "working" && <p role="status">This terminal is working. It can move when idle.</p>}
        </>
      )}
    </section>
  );
}
