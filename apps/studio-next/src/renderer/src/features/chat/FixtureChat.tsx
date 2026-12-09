import { Approval, Composer, ComposerContext } from "@matrix-os/studio-ui";
import { Folder, GitBranch, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { Tab } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { useRunCommand } from "@/shell/commands";
import { ChatHeader, ChatLayout, NewChatHero, Thread } from "./ChatView";
import { CHAT_FIXTURES, type FixtureState } from "./fixtures";
import { ModelPicker } from "./ModelPicker";
import { RunOnMenu, type HarnessLogin } from "./RunOnMenu";
import { useCatalog } from "./store";

/** DESIGN FIXTURE renderer (dev, `?fixture=figma`): the Figma chat states with the live model menu. */
const FIGMA_MODEL = { harness: "claude", model: "Opus 5", effort: "High" } as const;

/** 93.5 (3509:249049): what each drawn computer runs, and the harness logins on This Mac. */
const RUN_ON_FIXTURE = {
  summaries: { primary: "Matrix AI · Claude", "this-mac": "Claude · Codex · Pi", "build-server": "Codex · OpenCode", "kiki-staging": "Reconnecting", "old-laptop": "Offline" },
  logins: [
    { driverKind: "claude_code", label: "Signed in here", tone: "done", ready: true, instanceId: "fixture" },
    { driverKind: "codex", label: "Signed in here", tone: "done", ready: true, instanceId: "fixture" },
    { driverKind: "pi", label: "Token shared", tone: "info", ready: true, instanceId: "fixture" },
    { driverKind: "opencode", label: "Sign in here", tone: "needs-you", ready: false, instanceId: "fixture" },
  ] satisfies HarnessLogin[],
};

function FixtureComposer({ draft, setDraft, running, runOn = false }: { draft: string; setDraft(next: string): void; running: boolean; runOn?: boolean }) {
  const runNamed = useRunCommand();
  const { catalog } = useCatalog("primary");
  const [slot, setSlot] = useState(runOn ? "this-mac" : "primary");
  return (
    <Composer
      value={draft}
      onChange={setDraft}
      onSend={() => notify({ tone: "info", title: "Design fixture", body: "Open a real chat to send." })}
      onStop={() => notify({ tone: "info", title: "Design fixture", body: "Nothing is running here." })}
      state={running && !draft ? "streaming" : "idle"}
      {...(running ? { placeholder: "Queue a follow-up…" } : {})}
      onAttach={() => runNamed("chat.attach")}
      onMention={() => setDraft(`${draft}@`)}
      onDictate={() => runNamed("voice.dictate")}
      model={<ModelPicker catalog={catalog} selection={undefined} onChange={() => undefined} display={FIGMA_MODEL} />}
      context={(
        <>
          <ComposerContext icon={Folder} label="matrix-os" />
          <ComposerContext icon={GitBranch} label="fix-ci" />
          <RunOnMenu
            slot={slot}
            label={slot === "this-mac" ? "This Mac" : slot === "primary" ? "Main computer" : slot}
            canMove
            fixture={RUN_ON_FIXTURE}
            onMove={setSlot}
            onHarness={() => notify({ tone: "info", title: "Design fixture", body: "Pick a harness on a real chat." })}
            onSignIn={() => runNamed("settings.agents")}
          />
        </>
      )}
      contextEnd={<ComposerContext icon={ShieldCheck} label="Ask before commands" />}
    />
  );
}

function header(title: string, subtitle: string, runNamed: (id: string) => void) {
  return (
    <ChatHeader
      title={title}
      subtitle={subtitle}
      onChanges={() => runNamed("chat.changes")}
      onTerminal={() => runNamed("terminal.new")}
      onPanel={() => useWorkspace.getState().toggleRightPanel("chat.history")}
    />
  );
}

export function FixtureNewChat() {
  const runNamed = useRunCommand();
  const [draft, setDraft] = useState("");
  // `&chat=runon` draws 93.5: a new chat on This Mac with the Run on menu open.
  const runOn = new URLSearchParams(location.search).get("chat") === "runon";
  return (
    <ChatLayout empty header={header("New chat", runOn ? "matrix-os · This Mac" : "matrix-os · Main computer", runNamed)} dock={(
      <NewChatHero project="matrix-os" onNoProject={() => undefined} onSuggestion={setDraft} composer={<FixtureComposer draft={draft} setDraft={setDraft} running={false} runOn={runOn} />} />
    )} />
  );
}

export function FixtureChat({ tab, state }: { tab: Tab; state: FixtureState }) {
  const runNamed = useRunCommand();
  const fixture = CHAT_FIXTURES[state];
  const [draft, setDraft] = useState(fixture.draft ?? "");
  // The tab badge follows the drawn state (working spinner, needs-you dot, failed).
  useEffect(() => {
    const status = state === "streaming" ? "working" : state === "approval" ? "needs-you" : "failed";
    if (tab.status !== status) useWorkspace.getState().updateTab(tab.id, { status });
  }, [state, tab.id, tab.status]);
  const quiet = () => notify({ tone: "info", title: "Design fixture", body: "Approvals work on a real chat." });
  return (
    <ChatLayout
      header={header(tab.title, fixture.subtitle, runNamed)}
      dock={(
        <div className="flex flex-col gap-2.5">
          {fixture.approval ? (
            <Approval title={fixture.approval.title} command={fixture.approval.command} where={fixture.approval.where} onApprove={quiet} onApproveAlways={quiet} onDeny={quiet} />
          ) : null}
          <FixtureComposer draft={draft} setDraft={setDraft} running={fixture.running && !fixture.approval} />
        </div>
      )}
    >
      <Thread items={fixture.items} onAction={() => quiet()} onCopy={() => notify({ tone: "success", title: "Copied" })} onOpenFile={() => runNamed("files.open")} />
    </ChatLayout>
  );
}
