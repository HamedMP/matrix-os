import {CompanyDriveContextControl} from "./CompanyDriveContextControl";
import { chatResourceKey, canAddChatMention, isChatMention, orderChatResources, chatSlashStatusMessage, filterCanonicalSlashEntries, matchChatSlashToken, ProjectSkillDraftChips, useProjectChatSlashSkills, useProjectSkillDraft, type ProjectChatSlashScope } from "@matrix-os/ui";
import type {
  CanonicalChatResourceReference,
  ChatFollowUpDraft,
  CanonicalProviderCatalog,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderSetupAction,
} from "@matrix-os/contracts";
import { ChatFollowUpEditor, useChatFollowUpDraft, ChatComposerAttachButton, ChatComposerOptionControls, ChatSpeechInputButton, ChatSpeechQuotaStatus, chatSpeechControlVisible, DictationUnavailableButton, chatPermissionModeLabel, studioPermissionModeLabel, platformSpeechControlState, type ChatComposerOptionControl } from "@matrix-os/ui";
import { useDesktopPlanMode } from "./use-desktop-plan-mode";
import { findEffortOption, parseBtwCommand, ReplyChip } from "@matrix-os/ui";
import { Button, ChatComposerSelect, ComposerContextRow } from "@matrix-os/ui";
import { CHAT_QUEUE_PLACEHOLDER, ChatSteerQueueSwitch, isSteerShortcut, useChatFollowUpMode } from "@matrix-os/ui";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";
import { useDesktopChatDictation } from "./use-desktop-chat-dictation";
import { ChatDictationEditorSlot, ChatDictationMicButton } from "@matrix-os/ui/chat/dictation";
import * as Popover from "@radix-ui/react-popover";
import { AtSign } from "lucide-react";
import { Box, SquareTerminal } from "@renderer/lib/hugeicons";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { PromptInput } from "./elements/prompt-input";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "./ComposerPromptEditor";
import { ResourceRows } from "./ComposerResourceRows";
import { ComposerMentionActions, type ComposerMentionAction } from "./ComposerMentionActions";
import {
  listCanonicalSlashEntries,
  updateCanonicalComposerOption,
  type CanonicalComposerSelection,
} from "./canonical-composer-state";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { DesktopRunOnControl } from "./DesktopRunOnControl";
import { ComposerReferenceTokenRow } from "./ComposerReferenceTokenRow";
import {
  buildSharedChatComposerSubmission,
  type ComposerReferenceToken,
  type SharedChatComposerSubmission,
} from "./composer-reference-tokens";
import { useConnectedDesktopSpeechInput } from "./DesktopSpeechInputControl";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnectedComputerLabel } from "../files/use-active-computer-label";

export type { ComposerReferenceToken, SharedChatComposerSubmission } from "./composer-reference-tokens";

const DEFAULT_PLACEHOLDER = "How can I help you today?";

export function supportsNativeFileAttachments(
  instance: CanonicalProviderInstanceDescriptor | undefined,
): boolean {
  return Boolean(instance?.supports.attachments.some((kind) => kind === "file" || kind === "image"));
}

function selectedOptionValue(
  selection: CanonicalComposerSelection,
  optionId: string,
): string | boolean | undefined {
  return selection.options.find((option) => option.id === optionId)?.value;
}

function SuggestionMenu({
  label,
  menuSide,
  anchorRef,
  children,
}: {
  label: string;
  menuSide: "top" | "bottom";
  anchorRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <Popover.Portal>
      <Popover.Content
        role="listbox"
        aria-label={label}
        data-preferred-side={menuSide}
        side={menuSide}
        align="start"
        sideOffset={8}
        collisionPadding={8}
        hideWhenDetached
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => {
          const target = event.target;
          const editor = target instanceof Element && target.closest('[data-slot="prompt-input-content"]');
          if (editor && anchorRef.current?.contains(editor)) event.preventDefault();
        }}
        onMouseDown={(event) => {
          // Keep the editor's selection while the pointer activates an option.
          if (event.button === 0 && event.target instanceof Element && event.target.closest('[role="option"]')) {
            event.preventDefault();
          }
        }}
        className="matrix-chat-composer-menu overflow-y-auto rounded-xl border p-2 shadow-xl"
        style={{
          zIndex: DESKTOP_Z_INDEX.popover,
          width: "var(--radix-popover-trigger-width)",
          maxWidth: "var(--radix-popover-content-available-width)",
          maxHeight: "min(20rem, var(--radix-popover-content-available-height))",
          borderColor: "var(--border-default)",
          background: "var(--bg-overlay)",
        }}
      >
        {children}
      </Popover.Content>
    </Popover.Portal>
  );
}

export function SharedChatComposer({
  permissionModeRequest = 0,
  modelPickerRequest = 0,
  value,
  onChange,
  draftScopeKey,
  followUp,
  projectSlashScope,
  projectSkillSubmitEnabled = true,
  setupAnswer = false,
  referenceTokens = [],
  onReferenceTokensChange,
  onAgentMention,
  mentionActions,
  onSubmit,
  onAbort,
  busy,
  submitWhileBusy = false,
  disabled = false,
  placeholder = DEFAULT_PLACEHOLDER,
  ariaLabel = "Message chat",
  catalog,
  selection,
  onSelectionChange,
  instanceLocked,
  automaticRouting = false,
  botControls,
  resources = [],
  resourceSearch,
  onAttach, attachmentsEnabled,
  onProviderSetup,
  providerCatalogLoading = false,
  onNewChat,
  attachments,
  leadingControls,
  studioBranch,
  footer,
  runActions,
  canSubmit,
  autoFocus,
  focusRequestId,
  maxLength,
  unavailableProviderLabel,
  menuSide = "top",
  layout = "default",
  speech,
  planApprovable = false,
  planApproveRequest,
  chatStarted = false,
  chatId = null,
  memorySwitch,
  btw,
  midRun,
}: {
  permissionModeRequest?: number;
  /** Bumping this opens the model and provider picker. */
  modelPickerRequest?: number;
  value: string;
  onChange: (value: string) => void;
  draftScopeKey?: string;
  followUp?: ChatFollowUpDraft;
  projectSlashScope?: ProjectChatSlashScope;
  projectSkillSubmitEnabled?: boolean;
  setupAnswer?: boolean;
  referenceTokens?: ComposerReferenceToken[];
  onReferenceTokensChange?: (tokens: ComposerReferenceToken[]) => void;
  onAgentMention?: (resource: CanonicalChatResourceReference, text: string, insertLegacy: () => void) => boolean;
  mentionActions?: readonly ComposerMentionAction[];
  /** May return the submission's promise; Plan approval waits for it before switching to Act mode. */
  onSubmit: (submission: SharedChatComposerSubmission) => void | Promise<unknown>;
  onAbort?: () => void;
  busy: boolean;
  submitWhileBusy?: boolean;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  catalog: CanonicalProviderCatalog;
  selection: CanonicalComposerSelection | null;
  onSelectionChange: (selection: CanonicalComposerSelection) => void;
  instanceLocked: boolean;
  automaticRouting?: boolean;
  botControls?: ReactNode;
  resources?: CanonicalChatResourceReference[];
  resourceSearch?: (query: string) => Promise<CanonicalChatResourceReference[]>;
  onAttach?: () => void;
  attachmentsEnabled?: boolean;
  onProviderSetup?: (
    instance: CanonicalProviderInstanceDescriptor,
    action: CanonicalProviderSetupAction,
  ) => void;
  onNewChat?: () => void;
  providerCatalogLoading?: boolean;
  attachments?: ReactNode;
  leadingControls?: ReactNode;
  studioBranch?: string;
  footer?: ReactNode;
  runActions?: ReactNode;
  canSubmit?: boolean;
  autoFocus?: boolean;
  focusRequestId?: number;
  maxLength?: number;
  unavailableProviderLabel?: string;
  menuSide?: "top" | "bottom";
  layout?: "default" | "narrow";
  speech?: { scopeKey: string; onDraft: (text: string) => void };
  /** WS-5 Plan mode: a plan reply is waiting for approval (last message is the agent's, no run active). */
  planApprovable?: boolean;
  /** Set by a host that mounts Studio's Plan card (Figma 83.5): bumping it approves, and the composer drops its own Approve button. */
  planApproveRequest?: number;
  /** The chat has messages: Run on (Figma 93.5) keeps it on its computer. */
  chatStarted?: boolean;
  /** The open chat, so a Plan approval that settles after a chat switch never changes the next chat. */
  chatId?: string | null;
  /** WS-5 "Remember this chat" switch, built by the host that knows the chat. */
  memorySwitch?: ReactNode;
  /** WS-5 A5: `/btw <question>` goes to the side chat instead of the main chat. */
  btw?: { onBtw(question: string): void; reply?: { messageId: string; label: string; clear(): void } | null } | null;
  /**
   * Set while a run is active and the composer queues (Figma 5.12): Studio shows the Steer/Queue switch, ↵ queues and
   * ⌘↵ submits with `steerActiveRun`, only when `steerAvailable` (the run takes same-run steering).
   */
  midRun?: { steerAvailable: boolean };
}) {
  const [dismissedSuggestionKey, setDismissedSuggestionKey] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [cursor, setCursor] = useState(value.length);
  const speechDraft = useConnectedDesktopSpeechInput(speech);
  const studioChat = useDesktopStudioV2Chat() === true;
  const dictation = useDesktopChatDictation({ studioChat: studioChat && !setupAnswer, disabled, editorRef });
  const speechActive = (speechDraft ? platformSpeechControlState(speechDraft).active : false) || Boolean(dictation?.active);
  const computerLabel = useConnectedComputerLabel(studioChat);
  const midRunActive = studioChat && !setupAnswer && Boolean(midRun);
  const steerAvailable = Boolean(midRun?.steerAvailable);
  const followUpMode = useChatFollowUpMode({ running: midRunActive, steerAvailable });
  const composerPlaceholder = midRunActive ? CHAT_QUEUE_PLACEHOLDER
    : studioChat && placeholder === DEFAULT_PLACEHOLDER
    ? "Ask anything. @ files, / commands"
    : placeholder;
  const currentValue = useRef(value);
  useLayoutEffect(() => { currentValue.current = value; });
  const submitOrBtw = (submission: SharedChatComposerSubmission) => {
    const question = btw ? parseBtwCommand(submission.text) : null;
    if (btw && question !== null) { btw.onBtw(question); onChange(""); return; }
    const reply = btw?.reply;
    if (reply) {
      // Keep the reply target until the send settles: a failed send restores the draft, and the reply with it.
      const sent = onSubmit({ ...submission, replyToMessageId: reply.messageId });
      void Promise.resolve(sent).catch((error: unknown) => {
        console.warn("[chat] Reply send failed:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => {
        // A failed send restores exactly the sent text: keep the reply then. Anything else (sent, or a new draft) clears it.
        if (currentValue.current.trim() !== submission.text.trim() || !submission.text.trim()) reply.clear();
      });
      return;
    }
    onSubmit(submission);
  };
  const planControl = useDesktopPlanMode({ catalog, selection, chatId, onSelectionChange, onSubmit, canApprove: planApprovable && !busy, draftEmpty: !value.trim(),
    ...(planApproveRequest === undefined ? {} : { approveRequest: planApproveRequest, approveButton: false }) });
  const lastEditorValueRef = useRef(value);
  const lastObservedValueRef = useRef(value);
  useEffect(() => {
    if (value === lastObservedValueRef.current) return;
    if (value !== lastEditorValueRef.current) setCursor(value.length);
    lastObservedValueRef.current = value;
  }, [value]);
  const instance = catalog.instances.find((candidate) => candidate.id === selection?.instanceId);
  const driveContextEnabled = !automaticRouting && instance?.supports.resources.includes("organization_drive") === true;
  const selectedResources = referenceTokens.flatMap(token => token.type === "resource" ? [token.resource] : []);
  const blockedDriveContext = !setupAnswer && selectedResources.some(resource => resource.kind === "organization_drive") && !driveContextEnabled;
  const waitingForProvider = providerCatalogLoading && !setupAnswer;
  const valueBeforeCursor = value.slice(0, cursor);
  const slashMatch = setupAnswer ? null : matchChatSlashToken(value, cursor);
  const resourceMatch = setupAnswer ? null : valueBeforeCursor.match(/(?:^|\s)@([^\s]*)$/);
  const slashQuery = slashMatch?.query ?? null;
  const resourceQuery = resourceMatch?.[1]?.toLocaleLowerCase() ?? null;
  const skillBinding = JSON.stringify([draftScopeKey, projectSlashScope?.scope, projectSlashScope?.projectId, Boolean(projectSlashScope?.read), instance?.id]);
  const projectSkillDraft = useProjectSkillDraft(skillBinding);
  const suggestion = useChatFollowUpDraft(followUp, draftScopeKey ?? "",
    !disabled && !busy && !setupAnswer && !waitingForProvider && !speechActive
      && !value && !referenceTokens.length && !projectSkillDraft.paths.length
      && (maxLength === undefined || (followUp?.text.length ?? 0) <= maxLength),
    text => editorRef.current?.insertTextIfEmpty(text) ?? false);
  const suggestionKey = slashQuery !== null
    ? `slash:${skillBinding}:${slashMatch?.start ?? 0}:${slashMatch?.token ?? ""}`
    : resourceQuery !== null
      ? `resource:${resourceMatch?.index ?? 0}:${resourceMatch?.[0] ?? ""}`
      : null;
  const suggestionDismissed = suggestionKey !== null && suggestionKey === dismissedSuggestionKey;
  const slashMenuOpen = slashQuery !== null && !suggestionDismissed;
  const resourceMenuOpen = resourceQuery !== null && !suggestionDismissed;
  const openResourcePicker = () => {
    setDismissedSuggestionKey(null);
    if (resourceQuery !== null) {
      editorRef.current?.focus();
      return;
    }
    const trigger = valueBeforeCursor && !/\s$/.test(valueBeforeCursor) ? " @" : "@";
    if (maxLength === undefined || value.length + trigger.length <= maxLength) {
      editorRef.current?.insertText(trigger, cursor);
    }
  };
  useEffect(() => {
    if (suggestionKey === null) setDismissedSuggestionKey(null);
  }, [suggestionKey]);
  const projectSkills = useProjectChatSlashSkills(projectSlashScope, slashMenuOpen);
  const slashLoading = providerCatalogLoading || projectSkills.loading;
  const slashEntries = listCanonicalSlashEntries(instance, projectSkills.catalog);
  const draftCanSubmit = canSubmit ?? (value.trim().length > 0 || referenceTokens.length > 0);
  const canSendProjectSkill = Boolean(!setupAnswer && projectSkillSubmitEnabled && projectSkillDraft.paths.length && projectSlashScope?.read);
  const canAttach = Boolean(onAttach && (attachmentsEnabled ?? supportsNativeFileAttachments(instance)));
  const [remoteResources, setRemoteResources] = useState<CanonicalChatResourceReference[]>([]);
  useEffect(() => {
    let cancelled = false;
    const query = resourceMenuOpen ? resourceQuery : null;
    if (query === null || !resourceSearch) {
      setRemoteResources([]);
      return () => { cancelled = true; };
    }
    void resourceSearch(query).then((results) => {
      if (!cancelled) setRemoteResources(results.slice(0, 50));
    }).catch(() => {
      // Keep the client diagnostic coarse so provider, path, and network details
      // are not exposed through the renderer console.
      console.warn("Chat resource search failed");
      if (!cancelled) setRemoteResources([]);
    });
    return () => { cancelled = true; };
  }, [resourceMenuOpen, resourceQuery, resourceSearch]);
  const filteredSlashEntries = slashQuery === null || slashLoading ? [] : filterCanonicalSlashEntries(slashEntries, slashQuery);
  const availableResources = orderChatResources([...resources, ...remoteResources])
    .filter((resource, index, all) => all.findIndex((candidate) => (
      chatResourceKey(candidate) === chatResourceKey(resource)
    )) === index)
    .filter((resource) => !isChatMention(resource) || canAddChatMention(referenceTokens.flatMap((token) => token.type === "resource" ? [token.resource] : []), resource));
  const filteredResources = resourceQuery === null ? [] : availableResources
    .filter((resource) => resource.label.toLocaleLowerCase().includes(resourceQuery));
  const queryToken = resourceQuery === null ? null : `@${resourceMatch?.[1] ?? ""}`;
  const canUseMacActions = !referenceTokens.length && !disabled && !busy && !speechActive && !projectSkillDraft.paths.length;
  const filteredMentionActions = resourceQuery !== null && canUseMacActions
    ? (mentionActions ?? []).filter(action => (action.consumeTrigger || value.trim() === queryToken)
      && `${action.label} ${action.keywords}`.toLowerCase().includes(resourceQuery))
    : [];
  const filteredNativeSkills = slashQuery !== null && canUseMacActions
    ? (mentionActions ?? []).filter(action => action.slashCommand?.includes(slashQuery))
    : [];
  const suggestionCount = slashMenuOpen
    ? filteredNativeSkills.length + filteredSlashEntries.length
    : resourceMenuOpen
      ? filteredMentionActions.length + filteredResources.length + (canAttach ? 1 : 0)
      : 0;
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const activeSuggestionIndex = Math.min(suggestionIndex, Math.max(0, suggestionCount - 1));
  useEffect(() => setSuggestionIndex(0), [resourceQuery, slashQuery, selection?.instanceId, draftScopeKey]);
  const currentSubmission = () => {
    const editorValue = editorRef.current?.readValue();
    const submission = buildSharedChatComposerSubmission(
      editorValue?.value ?? value,
      editorValue?.tokens ?? referenceTokens,
    );
    if (!canSendProjectSkill || !projectSlashScope) return submission;
    const prompt = projectSkillDraft.prompt(submission.text);
    return {
      ...submission, text: prompt, agentPrompt: prompt,
      projectSkill: { projectId: projectSlashScope.projectId, isCurrent: projectSkillDraft.isCurrent, onAccepted: projectSkillDraft.clear },
    };
  };
  const applyNativeAction = (action: ComposerMentionAction, trigger: string | null, end: number) => {
    const current = editorRef.current?.readValue();
    if (!current || current.value !== value || current.tokens.length) return;
    setDismissedSuggestionKey(suggestionKey);
    if (action.consumeTrigger && trigger) {
      editorRef.current?.removeTrigger(trigger, end);
      const remaining = editorRef.current?.readValue().value;
      if (remaining !== undefined && remaining !== current.value) {
        if (!remaining.trim() && action.defaultDraft) onChange(action.defaultDraft);
        action.select(current.value, remaining);
      }
    } else {
      action.select(current.value);
    }
  };
  const applySuggestion = (index: number) => {
    if (slashQuery !== null) {
      const skill = filteredNativeSkills[index];
      if (skill && slashMatch) {
        const suffix = value.slice(slashMatch.end).match(/^[a-z0-9_.-]*/i)?.[0] ?? "";
        applyNativeAction(skill, slashMatch.token + suffix, slashMatch.end + suffix.length);
        return;
      }
      const entry = filteredSlashEntries[index - filteredNativeSkills.length];
      if (entry) {
        if (entry.kind === "project_skill") {
          if (!slashMatch || !projectSkillDraft.select(entry.path)) return;
          const suffix = value.slice(slashMatch.end).match(/^[a-z0-9_.-]*/i)?.[0] ?? "";
          setDismissedSuggestionKey(suggestionKey);
          editorRef.current?.removeTrigger(slashMatch.token + suffix, cursor + suffix.length);
          return;
        }
        // Dismiss synchronously before Lexical publishes its rewritten value.
        setDismissedSuggestionKey(suggestionKey);
        editorRef.current?.insertToken({
          type: "invocation",
          label: entry.displayName,
          invocation: {
            kind: entry.kind,
            descriptorId: entry.id,
            invocation: entry.invocation,
          },
        }, slashMatch?.token ?? "", cursor);
      }
      return;
    }
    const action = filteredMentionActions[index];
    if (resourceMenuOpen && action) {
      applyNativeAction(action, queryToken, cursor);
      return;
    }
    const resourceIndex = index - filteredMentionActions.length;
    if (resourceQuery !== null && canAttach && resourceIndex === 0) {
      setDismissedSuggestionKey(suggestionKey);
      onAttach?.();
      return;
    }
    const resource = filteredResources[resourceIndex - (canAttach ? 1 : 0)];
    if (resourceQuery !== null && resource) {
      // Keep keyboard behavior deterministic after mouse or Enter selection:
      // the next Enter belongs to the composer, not the stale resource menu.
      setDismissedSuggestionKey(suggestionKey);
      const insert = () => editorRef.current?.insertToken({ type: "resource", resource }, `@${resourceMatch?.[1] ?? ""}`, cursor);
      const token = `@${resourceMatch?.[1] ?? ""}`;
      const text = value.slice(0, cursor - token.length) + value.slice(cursor);
      if (!onAgentMention?.(resource, text.trimEnd(), insert)) insert();
    }
  };
  const readyToSend = () => !slashMenuOpen && !resourceMenuOpen && !disabled && !speechActive && !blockedDriveContext
    && (draftCanSubmit || canSendProjectSkill) && !waitingForProvider;
  const onSuggestionKeyDown = (
    event: Pick<globalThis.KeyboardEvent, "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey" | "preventDefault">,
  ): boolean => {
    if (event.key === "Escape" && (slashMenuOpen || resourceMenuOpen)) {
      event.preventDefault();
      setDismissedSuggestionKey(suggestionKey);
      return true;
    }
    if (suggestionCount === 0) {
      // Figma 5.12: while a run is active ⌘↵ is Steer now and never sends a new turn; a run that can't take
      // same-run steering gets nothing. A waiting approval has already taken ⌘↵ in the capture phase.
      if (midRunActive && isSteerShortcut(event)) {
        event.preventDefault();
        if (steerAvailable && readyToSend()) submitOrBtw({ ...currentSubmission(), steerActiveRun: true });
        return true;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        // While a run is active ↵ queues, or steers once Steer now is picked in the switch.
        if (readyToSend()) submitOrBtw(followUpMode.sendSteers ? { ...currentSubmission(), steerActiveRun: true } : currentSubmission());
        return true;
      }
      return false;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setSuggestionIndex((activeSuggestionIndex + direction + suggestionCount) % suggestionCount);
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      applySuggestion(activeSuggestionIndex);
      return true;
    }
    return false;
  };
  const insertResource = (resource: CanonicalChatResourceReference) => {
    setDismissedSuggestionKey(suggestionKey);
    const token = resourceQuery !== null ? `@${resourceMatch?.[1] ?? ""}` : "";
    const insert = () => editorRef.current?.insertToken({ type: "resource", resource }, token, cursor);
    const text = token ? value.slice(0, cursor - token.length) + value.slice(cursor) : value;
    if (!onAgentMention?.(resource, text.trimEnd(), insert)) insert();
  };
  const composerOptions = selection
    ? instance?.options.filter((option) => option.placement === "composer") ?? []
    : [];
  // Studio v2 (3034:335/346): effort moves from the toolbar into the model menu.
  const effortOption = studioChat && selection ? findEffortOption(composerOptions) : undefined;
  const effortValue = effortOption && selection ? String(selectedOptionValue(selection, effortOption.id) ?? effortOption.values?.[0]?.value ?? "") : "";
  const effortChoices = (effortOption?.values ?? []).map((candidate) => ({ value: candidate.value, label: candidate.label }));
  const pickerStudio = studioChat ? {
    ...(effortValue ? { effortLabel: effortChoices.find((choice) => choice.value === effortValue)?.label ?? effortValue } : {}),
    ...(effortOption && selection ? { effort: { value: effortValue, options: effortChoices,
      onChange: (next: string) => onSelectionChange(updateCanonicalComposerOption(catalog, selection, effortOption.id, next)) } } : {}),
    ...(computerLabel ? { computerLabel } : {}),
  } : undefined;
  const permissionControl: ChatComposerOptionControl | undefined = selection ? {
    id: "permission-mode",
    label: "Permission mode",
    value: selection.permissionMode,
    options: (instance?.supports.permissionModes ?? []).map((mode) => ({ value: mode, label: chatPermissionModeLabel(mode) })),
    openRequest: permissionModeRequest,
    onChange: (permissionMode) => onSelectionChange({ ...selection, permissionMode }),
  } : undefined;
  const optionControls: ChatComposerOptionControl[] = selection ? [
    ...composerOptions.flatMap((option) => option.kind === "enum" && option.id !== effortOption?.id ? [{
      id: option.id,
      label: option.label,
      value: String(selectedOptionValue(selection, option.id) ?? option.values?.[0]?.value ?? ""),
      options: (option.values ?? []).map((candidate) => ({ value: candidate.value, label: candidate.label })),
      onChange: (next: string) => onSelectionChange(updateCanonicalComposerOption(catalog, selection, option.id, next)),
    }] : []),
    ...(!studioChat && permissionControl ? [permissionControl] : []),
  ] : [];
  const showResourceSuggestions = resourceMenuOpen && (canAttach || filteredResources.length > 0 || filteredMentionActions.length > 0);
  const suggestionMenuOpen = slashMenuOpen || showResourceSuggestions;
  const suggestionSessionOpen = slashMenuOpen || resourceMenuOpen;
  const dismissSuggestion = useEffectEvent(() => setDismissedSuggestionKey(suggestionKey));
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!suggestionSessionOpen || !anchor) return;

    // A retained desktop surface can become inert before a pending search has rows.
    const dismissIfInactive = () => {
      if (anchor.closest('[inert], [hidden], [aria-hidden="true"]')) dismissSuggestion();
    };
    const observer = new MutationObserver(dismissIfInactive);
    for (let ancestor: HTMLElement | null = anchor; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["inert", "hidden", "aria-hidden"] });
    }
    dismissIfInactive();
    return () => observer.disconnect();
  }, [suggestionSessionOpen]);
  const searchingWithoutMenu = Boolean(resourceSearch) && resourceMenuOpen && !suggestionMenuOpen;
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!searchingWithoutMenu || !anchor) return;

    // While the menu has no rows, Radix has no layer to dismiss.
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !anchor.contains(event.target)) dismissSuggestion();
    };
    const document = anchor.ownerDocument;
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [searchingWithoutMenu]);
  const composer = (
    <Popover.Anchor ref={anchorRef} className="matrix-chat-composer relative @container/chat-composer" data-slot="shared-chat-composer" data-project-setup-answer={setupAnswer || undefined} data-studio-chat={studioChat || undefined}>
      {slashMenuOpen ? (
        <SuggestionMenu label="Skills and commands" menuSide={menuSide} anchorRef={anchorRef}>
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--text-tertiary)" }}>
            {projectSkills.catalog ? "Project skills & commands" : "Skills & commands"}
          </p>
          {!filteredSlashEntries.length && !filteredNativeSkills.length ? <p role="status" className="px-2 py-2 text-xs" style={{color:"var(--text-secondary)"}}>{chatSlashStatusMessage({loading:slashLoading,instance,entryCount:slashEntries.length,projectSkills:projectSkills.catalog})}</p> : null}
          <ComposerMentionActions actions={filteredNativeSkills} selectedIndex={activeSuggestionIndex} onSelect={applySuggestion} />
          {filteredSlashEntries.map((entry, index) => (
            <button
              key={`${entry.kind}:${entry.id}`}
              type="button"
              role="option"
              aria-selected={activeSuggestionIndex === index + filteredNativeSkills.length}
              className="grid min-h-10 w-full grid-cols-[1rem_minmax(12rem,16rem)_minmax(0,1fr)] items-center gap-2 rounded-lg px-2 text-left hover:bg-[var(--bg-hover)] aria-selected:bg-[var(--bg-hover)]"
              onClick={() => applySuggestion(index + filteredNativeSkills.length)}
            >
              <span data-slot="skill-command-icon" className="flex items-center justify-center" style={{ color: "var(--text-tertiary)" }}>
                {entry.kind !== "command" ? <Box size={15} aria-hidden /> : <SquareTerminal size={15} aria-hidden />}
              </span>
              <span data-slot="skill-command-name" className="truncate whitespace-nowrap font-medium" style={{ color: "var(--text-primary)" }}>{entry.invocation}</span>
              <span className="truncate text-sm" style={{ color: "var(--text-tertiary)" }}>{entry.description}</span>
            </button>
          ))}
        </SuggestionMenu>
      ) : showResourceSuggestions ? (
        <SuggestionMenu label="Add" menuSide={menuSide} anchorRef={anchorRef}>
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--text-tertiary)" }}>Add</p>
          <ComposerMentionActions actions={filteredMentionActions} selectedIndex={activeSuggestionIndex} onSelect={applySuggestion} />
          <ResourceRows
            role="option"
            canAttach={canAttach}
            resources={filteredResources}
            selectedIndex={activeSuggestionIndex - filteredMentionActions.length}
            onAttach={() => onAttach?.()}
            onResource={insertResource}
          />
        </SuggestionMenu>
      ) : null}
      <CompanyDriveContextControl botContext={automaticRouting} resources={selectedResources} enabled={driveContextEnabled} disabled={disabled} query={resourceMenuOpen ? resourceQuery : null} onSelect={insertResource}/>
      <PromptInput
        value={value}
        onChange={onChange}
        onSubmit={() => {
          if (!blockedDriveContext && !speechActive) {
            const submission = currentSubmission();
            if (!waitingForProvider) submitOrBtw(submission);
          }
        }}
        onAbort={onAbort}
        busy={busy}
        /* Figma 5.12: the round action stays Stop for the whole run in Studio; ↵ and ⌘↵ queue or steer the draft. */
        submitWhileBusy={submitWhileBusy && !midRunActive}
        disabled={disabled}
        canSubmit={!waitingForProvider && !blockedDriveContext && !speechActive && !disabled && (draftCanSubmit || canSendProjectSkill)}
        autoFocus={autoFocus}
        focusRequestId={focusRequestId}
        layout={layout}
        sendTestId={studioChat && !setupAnswer && !busy ? "studio-chat-send" : undefined}
        sendInline={dictation?.active}
        maxLength={maxLength}
        placeholder={composerPlaceholder}
        ariaLabel={ariaLabel}
        editor={(<ChatDictationEditorSlot dictation={dictation}>
          <ChatFollowUpEditor suggestion={suggestion}>
            <ComposerPromptEditor
              ref={editorRef}
              value={value}
              tokens={referenceTokens}
              onChange={(nextValue, nextTokens, nextCursor) => {
                lastEditorValueRef.current = nextValue;
                setCursor(nextCursor);
                onChange(nextValue);
                onReferenceTokensChange?.(nextTokens);
              }}
              onKeyDown={onSuggestionKeyDown}
              placeholder={suggestion ? "" : composerPlaceholder}
              ariaLabel={ariaLabel}
              testId={studioChat && !setupAnswer ? "studio-chat-composer" : undefined}
              disabled={disabled}
              maxLength={maxLength}
              autoFocus={autoFocus}
              focusRequestId={focusRequestId}
            />
          </ChatFollowUpEditor>
        </ChatDictationEditorSlot>)}
        attachments={attachments || projectSkillDraft.paths.length || btw?.reply ? (
          <>
            {btw?.reply ? <div className="pt-2"><ReplyChip label={btw.reply.label} onClear={btw.reply.clear} /></div> : null}
            {projectSkillDraft.paths.length ? <div className="px-4 pt-3">
              <ProjectSkillDraftChips paths={projectSkillDraft.paths} onRemove={projectSkillDraft.remove} />
            </div> : null}
            {attachments ? <ComposerReferenceTokenRow tokens={[]} attachments={attachments} /> : null}
          </>
        ) : null}
        footer={footer}
        status={speechDraft ? <ChatSpeechQuotaStatus speech={speechDraft} /> : undefined}
        controls={dictation?.active ? null : (
          <>
            {canAttach || (studioChat && onAttach) ? <ChatComposerAttachButton studio={studioChat} disabled={disabled || !canAttach}
              title={canAttach ? undefined : selection ? "Attachments are unavailable in this chat" : "Choose a model to attach files"}
              onClick={() => onAttach?.()} /> : null}
            {studioChat && !setupAnswer ? <Button type="button" tone="studio" variant="ghost" size="icon" aria-label="Add context" title="Add context"
              className="size-7 px-0" disabled={disabled || !(canAttach || availableResources.length || resourceSearch || mentionActions?.length)}
              onClick={openResourcePicker}><AtSign size={15} aria-hidden /></Button> : null}
            {studioChat ? null : leadingControls}
          </>
        )}
        trailingControls={dictation?.active ? null : (
          <>
            {!studioChat && speechDraft ? <ChatSpeechInputButton speech={speechDraft} disabled={disabled || busy} /> : null}
            {runActions}
            {automaticRouting ? botControls : <ProviderModelPicker
              catalog={catalog}
              selection={selection}
              instanceLocked={instanceLocked}
              disabled={disabled}
              loading={providerCatalogLoading}
              unavailableProviderLabel={unavailableProviderLabel}
              menuSide={menuSide}
              onSetupAction={onProviderSetup}
              onNewChat={onNewChat}
              openRequest={modelPickerRequest}
              onChange={onSelectionChange}
              {...(pickerStudio ? { studio: pickerStudio } : {})}
            />}
            <ChatComposerOptionControls controls={optionControls} openRequest={permissionModeRequest} menuSide={menuSide} />
            {planControl}
            {memorySwitch}
            {dictation ? <ChatDictationMicButton dictation={dictation} disabled={disabled || busy} />
              : studioChat ? speechDraft && chatSpeechControlVisible(speechDraft)
              ? <ChatSpeechInputButton speech={speechDraft} disabled={disabled || busy} /> : <DictationUnavailableButton /> : null}
          </>
        )}
      />
      {studioChat ? <ComposerContextRow branch={studioBranch} computerLabel={computerLabel} projectControl={leadingControls}
        computerControl={<DesktopRunOnControl chatStarted={chatStarted} catalog={catalog} menuSide={menuSide} {...(computerLabel ? { currentLabel: computerLabel } : {})} />}
        permissionLabel={permissionControl && studioPermissionModeLabel(permissionControl.value)}
        permissionControl={permissionControl && permissionControl.options.length > 1 ? <ChatComposerSelect
          openRequest={permissionControl.openRequest} label={permissionControl.label} value={permissionControl.value}
          options={permissionControl.options} menuSide={menuSide} onChange={permissionControl.onChange} /> : undefined} /> : null}
      {midRunActive ? <ChatSteerQueueSwitch mode={followUpMode.mode} onModeChange={followUpMode.setMode} steerAvailable={steerAvailable} /> : null}
    </Popover.Anchor>
  );
  return (
    <Popover.Root open={suggestionMenuOpen} onOpenChange={(open) => {
      if (!open) setDismissedSuggestionKey(suggestionKey);
    }}>
      {composer}
    </Popover.Root>
  );
}
