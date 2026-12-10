import { Globe } from "lucide-react";
import { useMemo } from "react";
import { EmptyState } from "@matrix-os/studio-ui";
import { useWorkspace } from "@/platform/workspace";
import { useAllRuns, useRunSteps, type RunRef } from "./data";
import { navigateRun, openRunsTab } from "./navigate";
import { followedRun, runChatId } from "./model";
import { ApprovalCard, ControlBanner, LiveWindow, RunCard, StepList } from "./parts";

/**
 * Right panel "Agent browser" (84.1 / 84.2 / 84.17): follows the run of the chat in the active tab,
 * else the newest run that can still move. Banner with Observe / Take control / Stop (or Review),
 * the agent's page live, then its steps.
 */
export function AgentBrowserPanel() {
  const active = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null);
  const { runs } = useAllRuns();
  const chatId = active?.kind === "chat" && typeof active.params.chatId === "string" ? active.params.chatId : null;
  const pinned = active?.kind === "agent-browser" && typeof active.params.runId === "string" ? active.params.runId : null;
  const followed = useMemo<RunRef | null>(() => {
    const pool = chatId ? runs.filter((ref) => runChatId(ref.run) === chatId) : runs;
    const run = followedRun(pool.map((ref) => ref.run), pinned);
    return run ? pool.find((ref) => ref.run.runId === run.runId) ?? null : null;
  }, [chatId, pinned, runs]);

  if (!followed) {
    return (
      <EmptyState
        className="mt-16"
        icon={Globe}
        title="No agent is browsing"
        description={chatId ? "When this chat's agent opens a page, it shows here live." : "When an agent opens a page, it shows here live."}
      />
    );
  }
  return <Followed refRun={followed} following={chatId !== null} onAll={() => openRunsTab()} />;
}

function Followed({ refRun, following, onAll }: { refRun: RunRef; following: boolean; onAll(): void }) {
  const steps = useRunSteps(refRun);
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between px-3 pt-2">
        <span className="type-caption text-text-faint">{following ? `Following ${refRun.run.actorLabel}` : "Newest run"}</span>
        <button type="button" onClick={onAll} className="type-caption rounded-sm text-text-muted hover:text-text-primary">All browsers</button>
      </div>
      <ControlBanner refRun={refRun} navigate={navigateRun} />
      <div className="flex flex-col gap-4 p-3">
        <LiveWindow refRun={refRun} steps={steps} height={150} />
        {refRun.run.approval && (refRun.run.state === "waiting_approval" || refRun.run.state === "handoff") ? <ApprovalCard refRun={refRun} navigate={navigateRun} compact /> : null}
        <StepList steps={steps} />
      </div>
    </div>
  );
}

/** The run cards of one chat (84.1, 84.2, 84.6, 84.7, 84.8), for the chat transcript to mount. */
export function ChatBrowserRuns({ chatId }: { chatId: string }) {
  const { runs } = useAllRuns();
  const mine = useMemo(() => runs.filter((ref) => runChatId(ref.run) === chatId).reverse(), [chatId, runs]);
  if (!mine.length) return null;
  return <ChatRunList refs={mine} />;
}

function ChatRunList({ refs }: { refs: readonly RunRef[] }) {
  return (
    <div className="flex flex-col gap-3">
      {refs.map((ref) => <ChatRun key={`${ref.slot}|${ref.run.runId}`} refRun={ref} />)}
    </div>
  );
}

function ChatRun({ refRun }: { refRun: RunRef }) {
  const steps = useRunSteps(refRun.run.state === "browsing" ? refRun : null);
  return (
    <>
      <RunCard refRun={refRun} navigate={navigateRun} steps={steps} />
      {refRun.run.approval && refRun.run.state === "waiting_approval" ? <ApprovalCard refRun={refRun} navigate={navigateRun} /> : null}
    </>
  );
}
