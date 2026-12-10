import type { CanonicalChatModelSelection, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { AttachmentChip, Composer, ComposerContext, Menu, MenuItem } from "@matrix-os/studio-ui";
import { Folder, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { allCommands, useRunCommand } from "@/shell/commands";
import { sizeLabel, useAttachments } from "./attachments";
import { accessContext, defaultSelection, instanceById, PERMISSION_LABEL, routeId, selectionForRoute } from "./catalog";
import { ModelPicker } from "./ModelPicker";
import { RunOnMenu } from "./RunOnMenu";
import { chatApi, useChatStore } from "./store";

/**
 * The chat composer exactly as Figma 3034:634 / 3b.2: paperclip, @, model trigger, mic, send;
 * the context row below (project, Run on computer, access "Ask before commands"). Files come in
 * through the paperclip, paste or drop. State lives in `useComposerState` so the chat can send.
 */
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

/** The active chat's file picker, for ⌘U / the palette's "Attach files". */
let attachTarget: (() => void) | null = null;
export function openAttachPicker(): boolean {
  if (!attachTarget) return false;
  attachTarget();
  return true;
}

export function useComposerState({ slot, catalog, chatSelection }: {
  slot: string;
  catalog: CanonicalProviderCatalog | null;
  chatSelection: CanonicalChatModelSelection | undefined;
}) {
  const client = useClient();
  const [draft, setDraft] = useState("");
  const [modelOpen, setModelOpen] = useState(false);
  const [selection, setSelection] = useState<CanonicalChatModelSelection | undefined>();
  const [permissionMode, setPermissionMode] = useState<string | undefined>();

  // The chat's own model wins; otherwise the remembered or first runnable route.
  useEffect(() => {
    if (!catalog) return;
    setSelection((current) => chatSelection ?? current ?? defaultSelection(catalog, remembered()));
  }, [catalog, chatSelection]);

  const instance = catalog ? instanceById(catalog, selection?.instanceId) : undefined;
  const permissionModes = instance?.supports.permissionModes ?? [];
  const access = permissionMode && permissionModes.includes(permissionMode) ? permissionMode
    : permissionModes.includes("supervised") ? "supervised" : permissionModes[0];
  const attachments = useAttachments(chatApi(client, slot), instance?.supports.attachments ?? ["file"]);
  const choose = useCallback((next: CanonicalChatModelSelection) => { setSelection(next); remember(next); }, []);

  return {
    draft, setDraft, modelOpen, setModelOpen, selection, setSelection, choose, instance, permissionModes, access, setPermissionMode,
    attachments, remember,
  };
}

export type ComposerModel = ReturnType<typeof useComposerState>;

export function ChatComposer({ state, slot, computerLabel, active, busy, running, canMove, catalog, lockedInstanceId, projectName, onSend, onStop, onMove }: {
  state: ComposerModel;
  slot: string;
  computerLabel: string;
  active: boolean;
  busy: boolean;
  running: boolean;
  canMove: boolean;
  catalog: CanonicalProviderCatalog | null;
  lockedInstanceId: string | undefined;
  projectName: string | undefined;
  onSend(): void;
  onStop(): void;
  onMove(slot: string): void;
}) {
  const runNamed = useRunCommand();
  // Voice registers "voice.dictate" when it is available on this build; until then no mic.
  const canDictate = allCommands().some((command) => command.id === "voice.dictate");
  const keyless = useChatStore((store) => store.catalogs[slot]?.keyless);
  const fileInput = useRef<HTMLInputElement>(null);
  const accessAnchor = useRef<HTMLSpanElement>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const { attachments, draft, setDraft, selection, choose, access, permissionModes, instance } = state;
  const accessItem = access ? accessContext(access, instance?.supports.approvals ?? false) : undefined;

  useEffect(() => {
    if (!active) return;
    const open = () => fileInput.current?.click();
    attachTarget = open;
    return () => { if (attachTarget === open) attachTarget = null; };
  }, [active]);

  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    attachments.add(files);
  };
  const onDrop = (event: DragEvent) => {
    setDragging(false);
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    attachments.add(files);
  };

  const hasFiles = attachments.items.length > 0;
  return (
    <div
      onPaste={onPaste}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={onDrop}
      className={dragging ? "rounded-[18px] outline-2 outline-offset-2 outline-ring outline-dashed" : undefined}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(event) => {
          attachments.add([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <Composer
        value={draft}
        onChange={setDraft}
        onSend={onSend}
        onStop={onStop}
        canSendEmpty={hasFiles && !attachments.uploading}
        state={running && !draft.trim() && !hasFiles ? "streaming" : busy ? "disabled" : "idle"}
        placeholder={running ? "Queue a follow-up…" : "Ask anything. @ files, / commands"}
        autoFocus={active}
        onAttach={() => fileInput.current?.click()}
        onMention={() => setDraft(`${draft}${draft && !draft.endsWith(" ") ? " " : ""}@`)}
        {...(canDictate ? { onDictate: () => runNamed("voice.dictate") } : {})}
        {...(hasFiles ? {
          attachments: attachments.items.map((item) => (
            <AttachmentChip key={item.id} name={item.name} meta={sizeLabel(item.size)} image={item.image} state={item.state} onRemove={() => attachments.remove(item.id)} />
          )),
        } : {})}
        model={(
          <ModelPicker
            catalog={catalog}
            {...(keyless ? { keyless } : {})}
            selection={selection}
            onChange={choose}
            open={state.modelOpen}
            onOpenChange={state.setModelOpen}
            {...(lockedInstanceId ? { lockedInstanceId } : {})}
          />
        )}
        context={(
          <>
            {projectName ? <ComposerContext icon={Folder} label={projectName} /> : null}
            <RunOnMenu
              slot={slot}
              label={computerLabel}
              canMove={canMove}
              onMove={onMove}
              onHarness={(instanceId) => {
                const harness = catalog ? instanceById(catalog, instanceId) : undefined;
                const model = harness?.defaultSelection?.model ?? harness?.models.find((candidate) => candidate.availability === "available")?.id;
                const next = catalog && model ? selectionForRoute(catalog, routeId(instanceId, model), selection ?? { instanceId: "", model: "" }) : undefined;
                if (next) choose(next);
                else notify({ tone: "info", title: "That harness has no model ready here" });
              }}
              onSignIn={() => runNamed("settings.agents")}
            />
          </>
        )}
        contextEnd={access && accessItem ? (
          <span ref={accessAnchor} className="inline-flex">
            <ComposerContext icon={ShieldCheck} label={accessItem.label} title={accessItem.title} onClick={() => setAccessOpen((open) => !open)} />
            <Menu anchor={accessAnchor} open={accessOpen} onClose={() => setAccessOpen(false)} label="Access" side="top" align="end" width={200}>
              {permissionModes.map((mode) => (
                <MenuItem key={mode} role="menuitemradio" checked={mode === access} onSelect={() => { state.setPermissionMode(mode); setAccessOpen(false); }}>
                  {PERMISSION_LABEL[mode] ?? mode}
                </MenuItem>
              ))}
            </Menu>
          </span>
        ) : undefined}
      />
    </div>
  );
}
