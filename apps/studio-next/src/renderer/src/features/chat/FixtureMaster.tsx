import { AgentMark, Button, Composer, ComposerContext, MessageAssistant, MessageUser, Pill } from "@matrix-os/studio-ui";
import { Folder, Globe, GitBranch, Monitor, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { useRunCommand } from "@/shell/commands";
import { ChatHeader, ChatLayout, MasterScopeSwitch, SeesRow } from "./ChatView";
import { ModelPicker } from "./ModelPicker";
import { useCatalog } from "./store";

/**
 * DESIGN FIXTURE (dev `?fixture=figma&chat=master`): 5.1 Master chats (`3060:17209`) as drawn,
 * for pixel comparison: scope switch, Sees pills, the needs-you card and the delegation pills.
 * Live master chats render through LiveChat; this never shows with real data.
 */
const ASKS = [
  { name: "ux-pass", agent: "codex", where: "build-server · matrix-os", question: "Use the shared Button or keep the local one in Settings?", action: "Use shared" },
  { name: "migrate-billing", agent: "claude", where: "Main computer · matrix-os", question: "Run the 0042 migration against the preview database?", action: "Approve" },
  { name: "landing-copy", agent: "opencode", where: "This Mac · kiki", question: "Which headline: “Your AI’s own computer” or “Work from anywhere”?", action: "Answer" },
] as const;

const SCOPES = [
  { value: "global", label: "Global", icon: Globe },
  { value: "computer:primary", label: "Main computer", icon: Monitor },
  { value: "project:matrix-os", label: "matrix-os", icon: Folder },
];

const quiet = () => notify({ tone: "info", title: "Design fixture", body: "Open the live master chat to act." });

export function FixtureMaster() {
  const runNamed = useRunCommand();
  const { catalog } = useCatalog("primary");
  const [scope, setScope] = useState("global");
  const [draft, setDraft] = useState("");
  const header = (
    <ChatHeader
      strong
      title="Matrix"
      subtitle="Master chat · sees every computer and project"
      onChanges={() => runNamed("chat.changes")}
      onTerminal={() => runNamed("terminal.new")}
      onPanel={() => useWorkspace.getState().toggleRightPanel("chat.history")}
      end={<MasterScopeSwitch value={scope} options={SCOPES} onChange={setScope} onMore={() => useWorkspace.getState().toggleRightPanel("chat.history")} />}
    />
  );
  return (
    <ChatLayout
      header={header}
      dock={(
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={quiet}
          model={<ModelPicker catalog={catalog} selection={undefined} onChange={() => undefined} display={{ harness: "claude", model: "Opus 5", effort: "High" }} />}
          onAttach={quiet}
          onMention={() => setDraft(`${draft}@`)}
          onDictate={() => runNamed("voice.dictate")}
          context={<><ComposerContext icon={Folder} label="matrix-os" /><ComposerContext icon={GitBranch} label="fix-ci" /><ComposerContext icon={Monitor} label="Main computer" /></>}
          contextEnd={<ComposerContext icon={ShieldCheck} label="Ask before commands" />}
        />
      )}
    >
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 pt-6 pb-3">
        <SeesRow items={["3 computers", "4 projects", "14 agents", "Linear · ENG", "GitHub"]} />
        <MessageUser className="justify-start!">What’s running right now, and what needs me?</MessageUser>
        <MessageAssistant metaVisible meta="Opus 5 · 14s" onCopy={quiet}>14 agents are running on 3 computers. Three are waiting for you:</MessageAssistant>
        <div className="flex flex-col divide-y divide-border-default rounded-lg border border-border-default">
          {ASKS.map((ask) => (
            <div key={ask.name} className="flex h-[55px] items-start gap-2.5 px-3 pt-2.5">
              <AgentMark agent={ask.agent} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline gap-1.5">
                  <span className="type-body-medium text-text-primary">{ask.name}</span>
                  <span className="type-small text-text-muted">{ask.where}</span>
                </span>
                <span className="type-small truncate text-tint-text-needs-you">{ask.question}</span>
              </div>
              <Button size="sm" variant="outline" onClick={quiet}>Jump</Button>
              <Button size="sm" variant="primary" onClick={quiet}>{ask.action}</Button>
            </div>
          ))}
        </div>
        <MessageAssistant metaVisible meta="Opus 5 · 14s" onCopy={quiet}>7 are working (longest: release-notes · claude, 38m). 4 finished since 09:00, all with green tests.</MessageAssistant>
        <MessageUser className="justify-start!">Tell ux-pass to use the shared Button, then ping me when the preview is ready.</MessageUser>
        <MessageAssistant metaVisible meta="Opus 5 · 14s" onCopy={quiet}>Sent to ux-pass · codex on build-server. I will ping you when its preview on :5173 is up.</MessageAssistant>
        <div className="flex gap-1.5">
          <Pill tone="info">Delegated → ux-pass · codex</Pill>
          <Pill>Ping on preview ready</Pill>
        </div>
      </div>
    </ChatLayout>
  );
}
