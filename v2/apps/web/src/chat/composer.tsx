import { useWorld } from "../world";
import { isHarness } from "@mos/ui/components/harness-icon";
import { DriverPicker } from "./driver";
import type { HarnessStatus, ImageAttachment, Selection } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ChatComposer } from "@mos/ui/components/chat-composer";
import { ContextChip } from "@mos/ui/components/chip-select";
import { harnessNames } from "./driver";
import { IconButton } from "@mos/ui/components/icon-button";
import { ImageThumb } from "@mos/ui/components/image-thumb";
import { ModelPicker, type PickerGroup } from "@mos/ui/components/model-picker";
import { AtSign, Paperclip, ShieldCheck } from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { pickFiles } from "../files/pick-files";
import { CheckoutPicker } from "./checkout-picker";
import type { ChatFolder } from "./folder";
import { choose, defaultSelection, modelName, ready, rememberSelection, useHarnesses } from "./selection";
import { draftOf, setDraft, useDraft } from "./tabs";
import { useAttachments } from "./use-attachments";
import { useComposerMenu } from "./use-composer-menu";

const effortLabels = { low: "Low", medium: "Medium", high: "High", max: "Max" } as const;

const groupsOf = (harnesses: readonly HarnessStatus[], computer: string): PickerGroup[] =>
  harnesses.flatMap((status): PickerGroup[] => {
    if (!isHarness(status.harness)) return [];
    const label = harnessNames[status.harness];
    if (status.state === "ready" && status.models.length > 0)
      return [{ harness: status.harness, label: `${label} · ${computer}`, models: status.models }];
    if (status.harness !== "claude-code" && status.harness !== "codex") return [];
    if (status.state === "signed-out")
      return [{ harness: status.harness, label, models: [], note: `Sign in to ${label} in a terminal first.` }];
    return [];
  });

export type SendInput = {
  readonly text: string;
  readonly selection: Selection;
  readonly attachments: readonly ImageAttachment[];
};

type ChatInputProps = {
  readonly draftKey: string;
  readonly locked: Selection | null;
  readonly busy: boolean;
  readonly queue?: boolean;
  readonly onSteer?: (text: string) => Promise<boolean>;
  readonly folder: ChatFolder;
  readonly onSend: (input: SendInput) => Promise<boolean>;
  readonly onStop?: () => void;
  readonly onSideChat?: (text: string) => void;
  readonly notice?: ReactNode;
  readonly compact?: boolean;
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
};

export const ChatInput = (props: ChatInputProps) => {
  const { draftKey, locked, busy, folder, onSend, onStop, onSideChat, notice, compact = false, inputRef } = props;
  const list = useHarnesses(folder.computerId);
  const computer = useWorld().computers.find((c) => c.id === folder.computerId)?.name ?? "Unavailable";
  const text = useDraft(draftKey);
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<{ computerId: string; value: Selection } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [sending, setSending] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? fallbackRef;
  const images = useAttachments();
  const harnesses = list.kind === "ready" ? list.harnesses : [];
  const selection =
    (picked?.computerId === folder.computerId ? picked.value : null) ?? locked ?? defaultSelection(harnesses);
  const full = selection?.harness === "claude-code" || selection?.harness === "codex";
  const status = harnesses.find((candidate) => candidate.harness === selection?.harness);
  const model = status?.models.find((candidate) => candidate.id === selection?.model);

  const update = (next: string) => setDraft(draftKey, next);
  const focusAt = (position: number) =>
    window.requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(position, position);
      setCursor(position);
    });
  const menu = useComposerMenu({
    text,
    cursor,
    harness: selection?.harness ?? null,
    computerId: folder.computerId,
    cwd: folder.path,
    sideChat: full && !!onSideChat,
    onReplace: (value, at) => {
      update(value);
      focusAt(at);
    },
    ...(onSideChat
      ? {
          onSide: (rest: string) => {
            update("");
            onSideChat(rest);
          },
        }
      : {}),
  });
  const pick = (next: Selection) => {
    setPicked({ computerId: folder.computerId, value: next });
    rememberSelection(next);
  };
  const canSubmit =
    !choosing &&
    (!!text.trim() || images.ready.length > 0) &&
    !images.uploading &&
    !images.failed &&
    !!selection &&
    !!model &&
    (full || !images.images.length);
  const submit = async () => {
    if (!canSubmit || !selection || sending) return;
    setSending(true);
    images.handOver();
    const sent = await onSend({ text: text.trim(), selection, attachments: images.ready });
    setSending(false);
    if (sent) {
      if (draftOf(draftKey) === text) update("");
      images.sent();
    }
    ref.current?.focus();
  };
  const steer = async () => {
    if (!props.onSteer || sending || !text.trim() || images.images.length) return;
    setSending(true);
    try {
      if ((await props.onSteer(text.trim())) && draftOf(draftKey) === text) update("");
    } finally {
      setSending(false);
    }
  };
  const mention = () => {
    const before = text.slice(0, cursor);
    const glue = !before || before.endsWith(" ") || before.endsWith("\n") ? "@" : " @";
    update(`${before}${glue}${text.slice(cursor)}`);
    focusAt(before.length + glue.length);
  };
  const attach = async () => {
    const files = await pickFiles();
    if (files.length > 0) images.add(files);
  };

  const unavailable =
    list.kind === "failed"
      ? "The chat engine did not start. Reopen Matrix to try again."
      : list.kind === "ready" && ready(harnesses).length === 0
        ? "Install and sign in to an agent to start a chat."
        : null;

  return (
    <div className="flex w-full flex-col gap-1">
      <ChatComposer
        label="Ask anything"
        placeholder="Ask anything. @ files, $ skills, / commands"
        value={text}
        onValueChange={update}
        onSubmit={() => void submit()}
        {...(onStop ? { onStop } : {})}
        busy={busy || sending}
        canSubmit={canSubmit}
        inputRef={ref}
        autoFocus
        menu={menu.menu}
        onInputKey={(event) => {
          if (menu.onKey(event)) return true;
          if (!props.queue || event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return false;
          event.preventDefault();
          void submit();
          return true;
        }}
        onCursor={setCursor}
        {...(full ? { onFiles: images.add } : {})}
        notice={notice}
        attachments={
          images.images.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {images.images.map((image) => (
                <ImageThumb
                  key={image.key}
                  name={image.name}
                  src={image.url}
                  state={image.state}
                  {...(image.problem ? { problem: image.problem } : {})}
                  onRemove={() => images.remove(image.key)}
                />
              ))}
            </div>
          ) : null
        }
        tools={
          <>
            {props.onSteer ? (
              <Button
                title="Send directions to the running turn · ↵"
                disabled={sending || !text.trim() || !!images.images.length}
                onClick={() => void steer()}
              >
                Steer ↵
              </Button>
            ) : null}
            {props.queue && busy ? (
              <Button type="button" disabled={!canSubmit || sending} onClick={() => void submit()}>
                Queue ↵
              </Button>
            ) : null}
            {full ? (
              <IconButton label="Attach images" icon={<Paperclip />} onClick={() => void attach()} tooltipSide="top" />
            ) : null}
            <IconButton label="Mention a file" icon={<AtSign />} onClick={mention} tooltipSide="top" />
          </>
        }
        controls={
          selection && model ? (
            <>
              {!isHarness(selection.harness) || (!locked && ready(harnesses).some((h) => !isHarness(h.harness))) ? (
                <DriverPicker list={harnesses} selection={selection} pick={pick} locked={!!locked} />
              ) : null}
              {isHarness(selection.harness) ? (
                <ModelPicker
                  groups={groupsOf(harnesses, computer)}
                  harness={selection.harness}
                  model={{ id: model.id, name: modelName(harnesses, selection) }}
                  effort={selection.effort}
                  efforts={model.efforts.map((value) => ({ value, label: effortLabels[value] }))}
                  onSelect={(harness, modelId) => pick(choose(harnesses, selection, harness, modelId))}
                  onEffort={(effort) => pick({ ...selection, effort })}
                  {...(locked ? { locked: `This chat runs on ${harnessNames[locked.harness]}` } : {})}
                />
              ) : null}
            </>
          ) : (
            <span className="px-2 text-small text-muted-foreground">
              {list.kind === "loading" ? "Finding harnesses…" : "No model"}
            </span>
          )
        }
      />
      {compact ? null : (
        <div className="flex min-w-0 items-center gap-1 px-1">
          <CheckoutPicker
            draftKey={draftKey}
            folder={folder}
            editing={choosing}
            setEditing={setChoosing}
            sending={sending}
          />
          <span className="flex-1" />
          <ContextChip
            icon={<ShieldCheck />}
            label={
              status && !status.capabilities.approvals.commands
                ? "Text only"
                : full
                  ? "Ask before commands"
                  : "Agent permissions"
            }
            title={
              full
                ? "The agent asks before it runs a command or changes a file"
                : "This agent uses its own tool policy."
            }
          />
        </div>
      )}
      {unavailable ? <p className="px-1 text-small text-muted-foreground">{unavailable}</p> : null}
    </div>
  );
};
