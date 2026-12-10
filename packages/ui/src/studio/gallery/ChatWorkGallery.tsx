import { useState } from "react";
import { ChatHumanMessageBubble } from "../../chat/ChatHumanMessageBubble.js";
import { SupervisedToolApprovalCard } from "../../chat/SupervisedToolApprovalCard.js";
import { ChatApprovalDockProvider } from "../../chat/chat-approval-dock.js";
import { ChatNoticeCard } from "../../chat/ChatNoticeCard.js";
import { ChatDiffCard } from "../../chat/ChatDiffCard.js";
import { ChatPlanCard } from "../../chat/ChatPlanCard.js";
import { ChatMessageFileLink } from "../../chat/ChatInspectorTabs.js";
import { ChatReplyMeta } from "../../chat/ChatReplyMeta.js";
import { QueuedTurnsPanel } from "../../chat/composer/QueuedTurnsPanel.js";
import { ChatSteerQueueSwitch } from "../../chat/composer/ChatSteerQueueSwitch.js";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { ChatRunOnMenu } from "../../chat/composer/ChatRunOnMenu.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import { StudioModelPickerContent } from "../../chat/composer/StudioModelPicker.js";
import { STUDIO_PICKER_FIXTURE } from "./studio-picker-fixture.js";
import { WorkSteps, type WorkStep } from "../primitives/WorkSteps.js";
import { useStudioActiveViewMarker } from "../use-studio-flags.js";

const STEPS: WorkStep[] = [
  { id: "read", verb: "Read", icon: "read", detail: "packages/gateway/src/terminal/reconnect.ts", meta: "0.1s", state: "completed" },
  { id: "search", verb: "Searched", icon: "search", detail: "“setTimeout(reconnect” in packages/", meta: "0.3s", state: "completed" },
  { id: "ran", verb: "Ran", icon: "command", detail: "bun run test -- terminal/reconnect", meta: "exit 1", state: "failed", output: "1 test failed\n  reconnect › waits for close (2004 ms)" },
  { id: "repeat", verb: "Ran", icon: "command", detail: "bun run test -- terminal/reconnect --repeat 20", meta: "12s", state: "running" },
];

const QUEUED = [
  { id: "q1", chatId: "chat_g", clientRequestId: "req_q1", position: 1, parts: [{ type: "text", text: "Also update the docs page for reconnect" }], createdAt: "2026-12-10T01:00:00.000Z" },
  { id: "q2", chatId: "chat_g", clientRequestId: "req_q2", position: 2, parts: [{ type: "text", text: "Then run the e2e shell suite" }], createdAt: "2026-12-10T01:00:01.000Z" },
] as unknown as CanonicalChatQueuedTurn[];

/** Figma 3b.3 `3036:1861` (working, open) and 4.2 `3064:23175` (worked, closed): one 720 px thread column. */
export function ChatWorkGallery() {
  const [startedAt] = useState(() => Date.now() - 48_000);
  // The transcript styles are Studio-view only; the board previews them as Studio would.
  useStudioActiveViewMarker(true);
  return (
    <section className="st-gallery-board" aria-label="Chat work steps">
      <h3>Chat work steps</h3>
      <p>3b.3 3036:1861 · Work header 3034:660 + Tool call rows; 4.2 3064:23175 finished and closed.</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, width: 720 }} data-testid="chat-work-gallery">
        <div data-slot="bubble" style={{ alignSelf: "flex-end" }}>
          <ChatHumanMessageBubble>The reconnect test fails about 1 in 5 runs on CI. Can you find why and fix it?</ChatHumanMessageBubble>
        </div>
        <WorkSteps steps={STEPS} running startedAt={startedAt} />
        <WorkSteps steps={STEPS.map((step) => (step.state === "running" ? { ...step, state: "completed" } : step))} running={false} startedAt={0} endedAt={72_000} />
        <div data-testid="chat-reply-gallery">
          <p style={{ margin: 0, font: "var(--studio-text-body)", color: "var(--studio-text-primary)" }}>
            The <ChatMessageFileLink path="plugins/README.md" label="README.md" onOpen={() => undefined} /> explains that plugins live in a directory with
            a <code>matrixos.plugin.json</code> manifest and an <code>index.ts</code> exporting <code>register()</code>, which adds tools through the plugin API.
          </p>
          <ChatReplyMeta model="Opus 5" durationMs={14_000} onCopy={() => undefined} />
        </div>
        <ChatPlanCard title="Reconnect fix" estimate="about 25 min" onApprove={() => undefined} onEdit={() => undefined} onKeepPlanning={() => undefined} steps={[
          "Reproduce the race with a 2 s close delay in a test",
          "Make reconnect wait for the close event, not a timer",
          "Add a regression test for attach after reconnect",
          "Run the gateway suite and the flaky attach test 20 times",
          "Open a PR against main with a short write-up",
        ]} />
        <ChatDiffCard path="packages/gateway/src/terminal/reconnect.ts" additions={2} deletions={1} onOpen={() => undefined} hunks={[{ header: "@@ -41,4 +41,5 @@", lines: [
          { kind: "context", oldLine: 41, newLine: 41, text: "  const socket = connect(url);" },
          { kind: "del", oldLine: 42, newLine: null, text: "  setTimeout(reconnect, 2000);" },
          { kind: "add", oldLine: null, newLine: 42, text: "  const timer = deps.timer ?? setTimeout;" },
          { kind: "add", oldLine: null, newLine: 43, text: "  socket.once(\"close\", () => timer(reconnect, 2000));" },
          { kind: "context", oldLine: 43, newLine: 44, text: "  return socket;" },
        ] }]} />
        <ChatDiffCard path="packages/gateway/src/terminal/retry.ts" state="loading" />
        <ChatNoticeCard label="Agent work failed" failed actions={[{ key: "retry", label: "Retry" }]} onAction={() => undefined}>
          The model stopped before finishing. Your message is saved.
        </ChatNoticeCard>
        <div data-testid="chat-midrun-gallery" style={{ display: "flex", flexDirection: "column", width: 720 }}>
          <QueuedTurnsPanel turns={QUEUED} canSteer onSteer={() => undefined} onCancel={() => undefined} onReorder={() => undefined} />
          <div style={{ height: 104, border: "1px solid var(--studio-border-default)", borderRadius: 14, background: "var(--studio-surface-raised)" }} />
          <div style={{ padding: "12px 40px 0" }}>
            <ChatSteerQueueSwitch mode="steer" onModeChange={() => undefined} steerAvailable />
          </div>
          <div style={{ padding: "8px 40px 0" }}>
            <ChatSteerQueueSwitch mode="queue" onModeChange={() => undefined} steerAvailable={false} steerUnavailableReason="OpenCode can't take steering mid-run." />
          </div>
        </div>
        {/* Studio copy (Figma 4.2) comes from the dock context: the agent's name over the bare command. */}
        <ChatApprovalDockProvider studio context="in matrix-os · Main computer" agent="claude">
          <SupervisedToolApprovalCard
            approval={{ kind: "waiting", title: "Run a command · “bun run test -- terminal/reconnect”", summary: "Matrix wants to run a command on your computer. Nothing runs until you allow it.",
              bar: "Run a command", ask: "run a command", subject: "bun run test -- terminal/reconnect", allowOnce: true, allowForChat: true, decline: true }}
            onDecision={() => undefined}
          />
        </ChatApprovalDockProvider>
        <div style={{ width: 360, alignSelf: "flex-end", border: "1px solid var(--studio-border-default)", borderRadius: 12, background: "var(--studio-surface-raised)", boxShadow: "var(--studio-shadow-dialog)" }}>
          <ChatRunOnMenu selectedId="mac" onSelect={() => undefined} localLabel="This computer" computers={[
            { id: "mac", name: "This computer", harnesses: ["Claude", "Codex", "Pi"], mark: <ComputerMark identity={{ emoji: "💻", color: "cyan" }} /> },
            { id: "main", name: "Main computer", harnesses: ["Matrix AI", "Claude"], mark: <ComputerMark identity={{ emoji: "🐇", color: "violet" }} /> },
            { id: "build", name: "build-server", harnesses: ["Codex", "OpenCode"], mark: <ComputerMark identity={{ emoji: "🛠", color: "lime" }} /> },
            { id: "laptop", name: "old-laptop", harnesses: [], disabledReason: "Offline", mark: <ComputerMark identity={{ emoji: "📦", color: "slate" }} /> },
          ]} localHarnesses={[
            { id: "claude", name: "Claude", agent: "claude", state: "signed_in" },
            { id: "codex", name: "Codex", agent: "codex", state: "signed_in" },
            { id: "pi", name: "Pi", agent: "pi", state: "token_shared" },
            { id: "opencode", name: "OpenCode", agent: "opencode", state: "sign_in", onSignIn: () => undefined },
          ]} />
        </div>
        <div style={{ width: 380, alignSelf: "flex-end", border: "1px solid var(--studio-border-default)", borderRadius: 14, background: "var(--studio-surface-raised)", boxShadow: "var(--studio-shadow-float)" }}>
          <StudioModelPickerContent {...STUDIO_PICKER_FIXTURE} selected={STUDIO_PICKER_FIXTURE.choices[0]!} onSelect={() => undefined}
            computerLabel="Main computer" paidThrough="Claude Max · hamed@" effort={{ value: "high", options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }], onChange: () => undefined }} />
        </div>
      </div>
    </section>
  );
}
