import {
  canonicalChatApprovals, chatCreateTitle, masterChatHeadline,
  type CanonicalChatApprovalDecision, type CanonicalChatFailureActionKind, type CanonicalChatModelSelection,
} from "@matrix-os/contracts";
import { Approval, Menu, MenuItem } from "@matrix-os/studio-ui";
import { Folder, Globe, History, Monitor, SquarePen } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { useRunCommand } from "@/shell/commands";
import { ChatRequestError, chatErrorMessage } from "./api";
import { harnessName, modelDisplayName } from "./catalog";
import { ChatComposer, useComposerState } from "./ChatComposer";
import { ChatHeader, ChatLayout, MasterScopeSwitch, NewChatHero, SeesRow, Thread } from "./ChatView";
import { masterTabTitle } from "./master";
import { openChatMenu } from "./menu";
import { useChatProjects } from "./projects";
import { applyAdmission, chatApi, loadDetail, noteMaster, putRecord, setDetail, updateDetail, useCatalog, useChatEvents, useChatStore } from "./store";
import { activeRun, approvalPresentation, chatTabStatus, transcriptItems } from "./transcript";
import { formatKeys, IS_MAC } from "@/platform/keys";

const EMPTY_DETAIL = { messages: [], turns: [], runs: [], activities: [] };

/** A chat tab on real data: new chat (3b.2), running (3b.3), approval (3b.4), error (3b.5), master (5.1). */
export function LiveChat({ tab, active }: SurfaceProps) {
  const client = useClient();
  const runNamed = useRunCommand();
  const slot = tab.computer ?? "primary";
  const chatId = typeof tab.params.chatId === "string" ? tab.params.chatId : undefined;
  const master = typeof tab.params.master === "string" ? tab.params.master : undefined;
  const pendingProjectId = typeof tab.params.projectId === "string" ? tab.params.projectId : undefined;
  useChatEvents(slot);
  const { catalog } = useCatalog(slot);
  const entry = useChatStore((state) => (chatId ? state.details[chatId] : undefined));
  const loadError = useChatStore((state) => (chatId ? state.detailErrors[chatId] : undefined));
  const detail = entry?.detail;
  const { computers } = useComputers();
  const computerLabel = computers.find((computer) => computer.slot === slot)?.label ?? (slot === "primary" ? "Main computer" : slot);
  const projects = useChatProjects(slot);
  const projectId = detail?.record.projectId ?? pendingProjectId;
  const project = projectId ? projects.find((candidate) => candidate.id === projectId) : undefined;
  const api = chatApi(client, slot);

  // A master tab knows its scope; the chat behind it is created on first open.
  const [masterError, setMasterError] = useState(false);
  useEffect(() => {
    if (!master || chatId) return;
    let live = true;
    setMasterError(false);
    api.ensureMaster(master).then((result) => {
      if (!live) return;
      noteMaster(slot, result.record.chat.id);
      setDetail(slot, { record: result.record, ...EMPTY_DETAIL });
      void loadDetail(client, slot, result.record.chat.id);
      const current = useWorkspace.getState().tabs.find((candidate) => candidate.id === tab.id);
      if (current) useWorkspace.getState().updateTab(tab.id, { params: { ...current.params, chatId: result.record.chat.id } });
    }, (error: unknown) => {
      console.warn("[chat] master chat unavailable", error instanceof Error ? error.name : "UnknownError");
      if (live) setMasterError(true);
    });
    return () => { live = false; };
  }, [api, chatId, client, master, slot, tab.id]);

  useEffect(() => {
    if (chatId && !detail) void loadDetail(client, slot, chatId);
  }, [client, slot, chatId, detail]);

  const composer = useComposerState({ slot, catalog, chatSelection: detail?.record.chat.currentSelection });
  const { selection, instance, access } = composer;

  const [busy, setBusy] = useState(false);
  const running = detail ? activeRun(detail) : undefined;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);

  // `tick` re-derives "Working for Ns" every second while a run is going.
  const items = useMemo(() => {
    void tick;
    return detail ? transcriptItems(detail, { modelLabel: (model) => modelDisplayName(catalog, model) }) : [];
  }, [detail, catalog, tick]);
  const approval = useMemo(() => (detail ? canonicalChatApprovals(detail).find((candidate) => candidate.pending) : undefined), [detail]);
  const approvalCopy = useMemo(() => {
    if (!approval || !detail) return undefined;
    const driver = detail.runs.find((candidate) => candidate.id === approval.runId)?.driverKind;
    return approvalPresentation(approval.title, approval.description, driver ? harnessName(driver).toLowerCase() : "The agent");
  }, [approval, detail]);

  // Tab title and status follow the chat.
  const projectForScope = useMemo(() => {
    if (master?.startsWith("project:")) return projects.find((candidate) => candidate.id === master.slice("project:".length));
    return project ?? projects[0];
  }, [master, project, projects]);
  const title = master
    ? masterTabTitle(master, { computer: computerLabel, ...(projectForScope ? { project: projectForScope.name } : {}) })
    : detail?.record.chat.title ?? (chatId ? tab.title : "New chat");
  const status = detail ? chatTabStatus(detail) : undefined;
  useEffect(() => {
    const patch: { title?: string; status?: typeof status } = {};
    if (title !== tab.title) patch.title = title;
    if (status && status !== tab.status) patch.status = status;
    if (Object.keys(patch).length) useWorkspace.getState().updateTab(tab.id, patch);
  }, [title, status, tab.id, tab.title, tab.status]);

  // Looking at a finished chat clears its "Done" (once per run; a failure just leaves the badge).
  const completion = detail?.record.latestSuccessfulCompletion;
  const acknowledged = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !chatId || !completion?.unacknowledged || acknowledged.current === completion.runId) return;
    acknowledged.current = completion.runId;
    api.acknowledge(chatId, completion.runId).then((record) => putRecord(slot, record), (error: unknown) => {
      console.warn("[chat] completion not acknowledged", error instanceof Error ? error.name : "UnknownError");
    });
  }, [active, api, chatId, completion, slot]);

  const send = useCallback(async () => {
    const body = composer.draft.trim();
    const attachments = composer.attachments.parts;
    if ((!body && attachments.length === 0) || busy) return;
    if (composer.attachments.uploading) {
      notify({ tone: "info", title: "Still attaching", body: "Send again when the files are ready." });
      return;
    }
    if (!selection || !instance) {
      composer.setModelOpen(true);
      notify({ tone: "info", title: "Choose a model first" });
      return;
    }
    setBusy(true);
    const sentAttachments = composer.attachments.items;
    composer.setDraft("");
    composer.attachments.clear();
    try {
      let id = chatId;
      if (!id) {
        const record = await api.create({
          title: chatCreateTitle({ prompt: body || attachments[0]?.label || "" }), currentSelection: selection,
          ...(pendingProjectId ? { projectId: pendingProjectId } : {}),
        });
        id = record.chat.id;
        setDetail(slot, { record, ...EMPTY_DETAIL });
        useWorkspace.getState().updateTab(tab.id, { title: record.chat.title, params: { ...tab.params, chatId: id } });
      }
      const turn = {
        parts: [...(body ? [{ type: "text" as const, text: body }] : []), ...attachments], selection,
        interactionMode: instance.supports.interactionModes[0] ?? "default",
        permissionMode: access ?? "supervised",
      };
      const attempt = async () => {
        const current = useChatStore.getState().details[id]?.detail;
        const baseRevision = current?.record.chat.revision ?? 0;
        if (current && activeRun(current)) {
          await api.queueTurn(id, { ...turn, baseRevision });
          void loadDetail(client, slot, id);
          return;
        }
        const admission = await api.sendTurn(id, { ...turn, baseRevision });
        updateDetail(id, (loaded) => applyAdmission(loaded, admission));
      };
      try {
        await attempt();
      } catch (error: unknown) {
        if (!(error instanceof ChatRequestError && error.code === "chat_conflict")) throw error;
        await loadDetail(client, slot, id);
        await attempt();
      }
      composer.remember(selection);
    } catch (error: unknown) {
      console.warn("[chat] send failed", error instanceof Error ? error.name : "UnknownError");
      composer.setDraft(body);
      composer.attachments.restore(sentAttachments);
      notify({ tone: "error", title: "Message not sent", body: chatErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }, [access, api, busy, chatId, client, composer, instance, pendingProjectId, selection, slot, tab.id, tab.params]);

  const stop = useCallback(async () => {
    if (!chatId || !running) return;
    try {
      await api.cancelRun(chatId, running.id);
      void loadDetail(client, slot, chatId);
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't stop", body: chatErrorMessage(error) });
    }
  }, [api, chatId, client, running, slot]);

  // One decision per approval: a second click or ⌘↵ while the first is in flight does nothing.
  const deciding = useRef<string | null>(null);
  const decide = useCallback(async (decision: CanonicalChatApprovalDecision) => {
    if (!chatId || !approval || deciding.current === approval.approvalId) return;
    deciding.current = approval.approvalId;
    try {
      await api.approve(chatId, approval.runId, approval.approvalId, decision, approval.actionDigest);
      void loadDetail(client, slot, chatId);
    } catch (error: unknown) {
      deciding.current = null;
      notify({ tone: "error", title: "Decision not sent", body: chatErrorMessage(error) });
    }
  }, [api, approval, chatId, client, slot]);

  // ⌘↵ approves once (never "for this chat"), from anywhere in the active chat, and never also sends the draft.
  useEffect(() => {
    if (!active || !approval) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void decide("approve");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, approval, decide]);

  const onAction = useCallback(async (kind: CanonicalChatFailureActionKind, turnId: string) => {
    if (kind === "retry" && chatId && detail) {
      try {
        const admission = await api.retryTurn(chatId, turnId, detail.record.chat.revision);
        updateDetail(chatId, (loaded) => applyAdmission(loaded, admission));
      } catch (error: unknown) {
        notify({ tone: "error", title: "Retry didn't start", body: chatErrorMessage(error) });
        void loadDetail(client, slot, chatId);
      }
    } else if (kind === "select_provider") composer.setModelOpen(true);
    else if (kind === "open_setup_terminal") runNamed("settings.agents");
    else runNamed("chat.new");
  }, [api, chatId, client, composer, detail, runNamed, slot]);

  const switchMaster = useCallback((scope: string) => {
    if (scope === master) return;
    // The scope's own chat loads in place (ensureMaster runs again for the new scope).
    useWorkspace.getState().updateTab(tab.id, { params: { master: scope } });
  }, [master, tab.id]);

  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const scopeOptions = useMemo(() => [
    { value: "global", label: "Global", icon: Globe },
    { value: `computer:${slot}`, label: computerLabel, icon: Monitor },
    ...(projectForScope ? [{ value: `project:${projectForScope.id}`, label: projectForScope.name, icon: Folder }] : []),
  ], [computerLabel, projectForScope, slot]);

  const header = master ? (
    <ChatHeader
      strong
      title="Matrix"
      subtitle={masterChatHeadline(master as Parameters<typeof masterChatHeadline>[0], master.startsWith("project:") ? projectForScope?.name : computerLabel)}
      onChanges={() => runNamed("chat.changes")}
      onTerminal={() => runNamed("terminal.new")}
      onPanel={() => useWorkspace.getState().toggleRightPanel("chat.history")}
      end={(
        <>
          <MasterScopeSwitch value={master} options={scopeOptions} onChange={switchMaster} onMore={() => setMoreOpen((open) => !open)} moreRef={moreRef} />
          <Menu anchor={moreRef} open={moreOpen} onClose={() => setMoreOpen(false)} label="Master chat" align="end" width={200}>
            <MenuItem icon={SquarePen} shortcut={formatKeys("mod+n", IS_MAC)} onSelect={() => { setMoreOpen(false); runNamed("chat.new"); }}>New chat</MenuItem>
            <MenuItem icon={History} shortcut={formatKeys("mod+shift+h", IS_MAC)} onSelect={() => { setMoreOpen(false); useWorkspace.getState().toggleRightPanel("chat.history"); }}>Chat history</MenuItem>
          </Menu>
        </>
      )}
    />
  ) : (
    <ChatHeader
      title={title}
      subtitle={[project?.name, computerLabel].filter(Boolean).join(" · ")}
      onChanges={() => runNamed("chat.changes")}
      onTerminal={() => runNamed("terminal.new")}
      onPanel={() => useWorkspace.getState().toggleRightPanel("chat.history")}
      {...(detail ? { onTitleMenu: (point: { x: number; y: number }) => openChatMenu({ slot, record: detail.record }, point) } : {})}
    />
  );

  const composerView = (
    <ChatComposer
      state={composer}
      slot={slot}
      computerLabel={computerLabel}
      active={active}
      busy={busy}
      running={Boolean(running)}
      canMove={!chatId && !master}
      catalog={catalog}
      lockedInstanceId={detail?.record.providerBinding?.instanceId}
      projectName={project?.name}
      onSend={() => void send()}
      onStop={() => void stop()}
      onMove={(next) => {
        if (chatId || next === slot) return;
        composer.setSelection(undefined);
        useWorkspace.getState().updateTab(tab.id, { computer: next, params: { ...tab.params, projectId: null } });
      }}
    />
  );

  const sees = useMemo(() => (master ? seesItems(master, computers.length, projects.length) : []), [computers.length, master, projects.length]);
  const empty = !master && (!chatId || (detail !== undefined && items.length === 0 && !busy));
  if (empty) {
    return (
      <ChatLayout empty header={header} dock={(
        <NewChatHero
          {...(project ? { project: project.name } : {})}
          onNoProject={() => useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, projectId: null } })}
          composer={composerView}
          onSuggestion={(text) => composer.setDraft(text)}
        />
      )} />
    );
  }

  return (
    <ChatLayout
      header={header}
      dock={(
        <div className="flex flex-col gap-2.5">
          {approval && approvalCopy ? (
            <Approval
              title={approvalCopy!.title}
              command={approvalCopy!.command}
              where={project ? `in ${project.name} · ${computerLabel}` : `on ${computerLabel}`}
              onApprove={() => void decide("approve")}
              {...(approval.allowedDecisions.includes("approve_for_session") ? { onApproveAlways: () => void decide("approve_for_session") } : {})}
              onDeny={() => void decide("decline")}
            />
          ) : null}
          {detail?.queuedTurns?.length ? (
            <div className="flex flex-col gap-1 px-2">
              {detail.queuedTurns.map((queued) => (
                <span key={queued.id} className="type-caption truncate text-text-muted">
                  Queued · {queued.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ")}
                </span>
              ))}
            </div>
          ) : null}
          {composerView}
        </div>
      )}
    >
      {masterError && !detail ? <p className="type-small mx-auto max-w-[720px] pt-5 text-text-muted">The master chat isn't available on this computer yet.</p> : null}
      {loadError && !detail ? <p className="type-small mx-auto max-w-[720px] pt-5 text-text-muted">{loadError}</p> : null}
      <Thread
        items={items}
        {...(master ? { header: <SeesRow items={sees} />, userStart: true } : {})}
        {...(master && items.length === 0 && detail ? { footer: <p className="type-body text-text-muted">Ask what's running, what needs you, or tell an agent what to do next.</p> } : {})}
        onAction={(kind, turnId) => void onAction(kind, turnId)}
        onCopy={(text) => {
          void navigator.clipboard.writeText(text).then(
            () => notify({ tone: "success", title: "Copied" }),
            () => notify({ tone: "error", title: "Couldn't copy" }),
          );
        }}
        onOpenFile={(path) => runNamed(path ? "files.open" : "files.panel")}
      />
    </ChatLayout>
  );
}

/** "3 computers · 4 projects" for the master chat's scope. */
export function seesItems(scope: string, computers: number, projects: number): string[] {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (scope === "global") return [plural(Math.max(1, computers), "computer"), ...(projects ? [plural(projects, "project")] : [])];
  if (scope.startsWith("computer:")) return [plural(projects, "project")];
  return ["Files", "Terminals", "Chats"];
}
