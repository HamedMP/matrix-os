import {
  canonicalChatApprovals, chatCreateTitle, masterChatHeadline,
  type CanonicalChatApprovalDecision, type CanonicalChatFailureActionKind, type CanonicalChatModelSelection,
} from "@matrix-os/contracts";
import { Approval, Composer, ComposerContext, IconButton, Menu, MenuItem, SegmentedControl } from "@matrix-os/studio-ui";
import { Ellipsis, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { useRunCommand } from "@/shell/commands";
import { ChatRequestError, chatErrorMessage } from "./api";
import { defaultSelection, instanceById, modelDisplayName, PERMISSION_LABEL, routeId, selectionForRoute } from "./catalog";
import { RunOnMenu } from "./RunOnMenu";
import { ChatHeader, ChatLayout, NewChatHero, Thread } from "./ChatView";
import { ModelPicker } from "./ModelPicker";
import { applyAdmission, chatApi, loadCatalog, loadDetail, setDetail, updateDetail, useCatalog, useChatEvents, useChatStore } from "./store";
import { activeRun, chatTabStatus, transcriptItems } from "./transcript";

const REMEMBER_KEY = "studio-next.chat.selection";

function remembered(): CanonicalChatModelSelection | undefined {
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    return raw ? (JSON.parse(raw) as CanonicalChatModelSelection) : undefined;
  } catch (error: unknown) {
    console.warn("[chat] remembered model unreadable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}
function remember(selection: CanonicalChatModelSelection) {
  try { localStorage.setItem(REMEMBER_KEY, JSON.stringify(selection)); }
  catch (error: unknown) { console.warn("[chat] could not remember the model", error instanceof Error ? error.name : "UnknownError"); }
}

const MASTER_SCOPES = ["global", "computer:primary"] as const;

/** A chat tab on real data: new chat (3b.2), running (3b.3), approval (3b.4), error (3b.5), master (5.1). */
export function LiveChat({ tab, active }: SurfaceProps) {
  const client = useClient();
  const runNamed = useRunCommand();
  const slot = tab.computer ?? "primary";
  const chatId = typeof tab.params.chatId === "string" ? tab.params.chatId : undefined;
  const master = typeof tab.params.master === "string" ? tab.params.master : undefined;
  useChatEvents(slot);
  const { catalog, error: catalogError } = useCatalog(slot);
  const entry = useChatStore((state) => (chatId ? state.details[chatId] : undefined));
  const loadError = useChatStore((state) => (chatId ? state.detailErrors[chatId] : undefined));
  const detail = entry?.detail;
  const { computers } = useComputers();
  const computerLabel = computers.find((computer) => computer.slot === slot)?.label ?? (slot === "primary" ? "Main computer" : slot);

  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const accessAnchor = useRef<HTMLSpanElement>(null);
  const [selection, setSelection] = useState<CanonicalChatModelSelection | undefined>();
  const [permissionMode, setPermissionMode] = useState<string | undefined>();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (chatId && !detail) void loadDetail(client, slot, chatId);
  }, [client, slot, chatId, detail]);

  // The chat's own model wins; otherwise the remembered or first runnable route.
  useEffect(() => {
    if (!catalog) return;
    setSelection((current) => detail?.record.chat.currentSelection ?? current ?? defaultSelection(catalog, remembered()));
  }, [catalog, detail?.record.chat.currentSelection]);

  const instance = catalog ? instanceById(catalog, selection?.instanceId) : undefined;
  const permissionModes = instance?.supports.permissionModes ?? [];
  const access = permissionMode && permissionModes.includes(permissionMode) ? permissionMode
    : permissionModes.includes("supervised") ? "supervised" : permissionModes[0];

  const running = detail ? activeRun(detail) : undefined;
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

  // Tab title and status follow the chat.
  const title = master ? "Matrix" : detail?.record.chat.title ?? (chatId ? tab.title : "New chat");
  const status = detail ? chatTabStatus(detail) : undefined;
  useEffect(() => {
    const patch: Partial<typeof tab> = {};
    if (title !== tab.title) patch.title = title;
    if (status && status !== tab.status) patch.status = status;
    if (Object.keys(patch).length) useWorkspace.getState().updateTab(tab.id, patch);
  }, [title, status, tab]);

  const api = chatApi(client, slot);

  const send = useCallback(async (text: string) => {
    const body = text.trim();
    if (!body || busy) return;
    if (!selection || !instance) {
      setModelOpen(true);
      notify({ tone: "info", title: "Choose a model first" });
      return;
    }
    setBusy(true);
    setDraft("");
    try {
      let id = chatId;
      if (!id) {
        const record = await api.create({ title: chatCreateTitle({ prompt: body }), currentSelection: selection });
        id = record.chat.id;
        setDetail(slot, { record, messages: [], turns: [], runs: [], activities: [] });
        useWorkspace.getState().updateTab(tab.id, { title: record.chat.title, params: { ...tab.params, chatId: id } });
      }
      const turn = {
        parts: [{ type: "text" as const, text: body }], selection,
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
      remember(selection);
    } catch (error: unknown) {
      console.warn("[chat] send failed", error instanceof Error ? error.name : "UnknownError");
      setDraft(body);
      notify({ tone: "error", title: "Message not sent", body: chatErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }, [access, api, busy, chatId, client, instance, selection, slot, tab.id, tab.params]);

  const stop = useCallback(async () => {
    if (!chatId || !running) return;
    try {
      await api.cancelRun(chatId, running.id);
      void loadDetail(client, slot, chatId);
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't stop", body: chatErrorMessage(error) });
    }
  }, [api, chatId, client, running, slot]);

  const decide = useCallback(async (decision: CanonicalChatApprovalDecision) => {
    if (!chatId || !approval) return;
    try {
      await api.approve(chatId, approval.runId, approval.approvalId, decision, approval.actionDigest);
      void loadDetail(client, slot, chatId);
    } catch (error: unknown) {
      notify({ tone: "error", title: "Decision not sent", body: chatErrorMessage(error) });
    }
  }, [api, approval, chatId, client, slot]);

  // ⌘↵ approves from anywhere in the active chat (Approval also handles it while focused).
  useEffect(() => {
    if (!active || !approval) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.defaultPrevented) {
        event.preventDefault();
        void decide("approve");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
    } else if (kind === "select_provider") setModelOpen(true);
    else if (kind === "open_setup_terminal") runNamed("settings.agents");
    else runNamed("chat.new");
  }, [api, chatId, client, detail, runNamed, slot]);

  const switchMaster = useCallback(async (scope: string) => {
    try {
      const result = await api.ensureMaster(scope);
      setDetail(slot, { record: result.record, messages: [], turns: [], runs: [], activities: [] });
      void loadDetail(client, slot, result.record.chat.id);
      useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, chatId: result.record.chat.id, master: scope } });
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't open that master chat", body: chatErrorMessage(error) });
    }
  }, [api, client, slot, tab.id, tab.params]);

  const header = (
    <ChatHeader
      title={title}
      subtitle={master ? masterChatHeadline(master, computerLabel) : computerLabel}
      onChanges={() => runNamed("chat.changes")}
      onTerminal={() => runNamed("terminal.new")}
      onPanel={() => useWorkspace.getState().toggleRightPanel("chat.history")}
      {...(master ? {
        end: (
          <>
            <SegmentedControl
              size="md"
              label="Master chat scope"
              value={master}
              options={MASTER_SCOPES.map((scope) => ({ value: scope, label: scope === "global" ? "Global" : computerLabel }))}
              onChange={(scope) => void switchMaster(scope)}
            />
            <IconButton icon={Ellipsis} label="Chat history" onClick={() => useWorkspace.getState().toggleRightPanel("chat.history")} />
          </>
        ),
      } : {})}
    />
  );

  const composer = (
    <Composer
      value={draft}
      onChange={setDraft}
      onSend={() => void send(draft)}
      onStop={() => void stop()}
      state={running && !draft.trim() ? "streaming" : busy ? "disabled" : "idle"}
      placeholder={running ? "Queue a follow-up…" : "Ask anything. @ files, / commands"}
      autoFocus={active}
      onAttach={() => runNamed("chat.attach")}
      onMention={() => setDraft((text) => `${text}${text && !text.endsWith(" ") ? " " : ""}@`)}
      onDictate={() => runNamed("voice.dictate")}
      model={(
        <ModelPicker
          catalog={catalog}
          selection={selection}
          onChange={(next) => { setSelection(next); remember(next); }}
          open={modelOpen}
          onOpenChange={setModelOpen}
          {...(detail?.record.providerBinding ? { lockedInstanceId: detail.record.providerBinding.instanceId } : {})}
        />
      )}
      context={(
        <RunOnMenu
          slot={slot}
          label={computerLabel}
          canMove={!chatId}
          onMove={(next) => {
            if (chatId || next === slot) return;
            setSelection(undefined);
            useWorkspace.getState().updateTab(tab.id, { computer: next });
          }}
          onHarness={(instanceId) => {
            const harness = catalog ? instanceById(catalog, instanceId) : undefined;
            const model = harness?.defaultSelection?.model ?? harness?.models.find((candidate) => candidate.availability === "available")?.id;
            const next = catalog && model && selection ? selectionForRoute(catalog, routeId(instanceId, model), selection) : undefined;
            if (next) { setSelection(next); remember(next); }
          }}
          onSignIn={() => runNamed("settings.agents")}
        />
      )}
      contextEnd={access ? (
        <span ref={accessAnchor} className="inline-flex">
          <ComposerContext icon={ShieldCheck} label={PERMISSION_LABEL[access] ?? access} title="Who approves commands" onClick={() => setAccessOpen((open) => !open)} />
          <Menu anchor={accessAnchor} open={accessOpen} onClose={() => setAccessOpen(false)} label="Access" side="top" align="end" width={200}>
            {permissionModes.map((mode) => (
              <MenuItem key={mode} role="menuitemradio" checked={mode === access} onSelect={() => { setPermissionMode(mode); setAccessOpen(false); }}>
                {PERMISSION_LABEL[mode] ?? mode}
              </MenuItem>
            ))}
          </Menu>
        </span>
      ) : undefined}
    />
  );

  useEffect(() => {
    if (!catalogError || catalog) return;
    notify({ id: `chat-catalog-${slot}`, tone: "warning", title: "Models are unavailable", body: "Check Agents & providers.", action: { label: "Retry", run: () => void loadCatalog(client, slot) } });
  }, [catalog, catalogError, client, slot]);

  const empty = !chatId || (detail !== undefined && items.length === 0 && !busy);
  if (empty && !master) {
    return (
      <ChatLayout empty header={header} dock={(
        <NewChatHero composer={composer} onSuggestion={(text) => setDraft(text)} />
      )} />
    );
  }

  return (
    <ChatLayout
      header={header}
      dock={(
        <div className="flex flex-col gap-2.5">
          {approval ? (
            <Approval
              title={approval.title}
              command={approval.description}
              where={`on ${computerLabel}`}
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
          {composer}
        </div>
      )}
    >
      {loadError && !detail ? <p className="type-small mx-auto max-w-[720px] pt-5 text-text-muted">{loadError}</p> : null}
      <Thread
        items={items}
        onAction={(kind, turnId) => void onAction(kind, turnId)}
        onCopy={(text) => {
          void navigator.clipboard.writeText(text).then(
            () => notify({ tone: "success", title: "Copied" }),
            () => notify({ tone: "error", title: "Couldn't copy" }),
          );
        }}
        onOpenFile={() => runNamed("files.open")}
      />
    </ChatLayout>
  );
}
