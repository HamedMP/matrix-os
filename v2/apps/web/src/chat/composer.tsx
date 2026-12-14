import type { HarnessStatus, Selection } from "@mos/contracts";
import { ChatComposer } from "@mos/ui/components/chat-composer";
import { ContextChip } from "@mos/ui/components/chip-select";
import { harnessNames } from "@mos/ui/components/harness-icon";
import { ModelPicker, type PickerGroup } from "@mos/ui/components/model-picker";
import { Folder, ShieldCheck } from "lucide-react";
import { useRef, useState, type RefObject } from "react";

import { choose, defaultSelection, modelName, ready, rememberSelection, useHarnesses } from "./selection";
import { draftOf, setDraft } from "./tabs";
import { AttachSnippet, MentionButton } from "./snippet";

const effortLabels = { low: "Low", medium: "Medium", high: "High", max: "Max" } as const;

const groupsOf = (harnesses: readonly HarnessStatus[]): PickerGroup[] =>
  harnesses.flatMap((status): PickerGroup[] => {
    const label = harnessNames[status.harness];
    if (status.state === "ready" && status.models.length > 0)
      return [{ harness: status.harness, label: `${label} · This computer`, models: status.models }];
    if (status.harness !== "claude-code" && status.harness !== "codex") return [];
    if (status.state === "signed-out")
      return [{ harness: status.harness, label, models: [], note: `Sign in to ${label} in a terminal first.` }];
    return [];
  });

type ChatInputProps = {
  readonly tabId: string;
  readonly locked: Selection | null;
  readonly busy: boolean;
  readonly onSend: (text: string, selection: Selection) => Promise<boolean>;
  readonly onStop?: () => void;
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
};

export const ChatInput = ({ tabId, locked, busy, onSend, onStop, inputRef }: ChatInputProps) => {
  const list = useHarnesses();
  const [text, setText] = useState(() => draftOf(tabId));
  const [picked, setPicked] = useState<Selection | null>(null);
  const [sending, setSending] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? fallbackRef;
  const harnesses = list.kind === "ready" ? list.harnesses : [];
  const selection = picked ?? locked ?? defaultSelection(harnesses);
  const status = harnesses.find((candidate) => candidate.harness === selection?.harness);
  const model = status?.models.find((candidate) => candidate.id === selection?.model);

  const update = (next: string) => {
    setText(next);
    setDraft(tabId, next);
  };
  const pick = (next: Selection) => {
    setPicked(next);
    rememberSelection(next);
  };
  const submit = async () => {
    const prompt = text.trim();
    if (!prompt || !selection || sending) return;
    setSending(true);
    const sent = await onSend(prompt, selection);
    setSending(false);
    if (sent) update("");
    ref.current?.focus();
  };
  const insert = (snippet: string) => {
    update(text ? `${text}\n\n${snippet}` : snippet);
    ref.current?.focus();
  };

  const notice =
    list.kind === "failed"
      ? "The chat engine did not start. Reopen Matrix to try again."
      : list.kind === "ready" && ready(harnesses).length === 0
        ? "Install and sign in to Claude Code or Codex on this computer to start a chat."
        : null;

  return (
    <div className="flex w-full flex-col gap-1">
      <ChatComposer
        label="Ask anything"
        placeholder="Ask anything. @ files, / commands"
        value={text}
        onValueChange={update}
        onSubmit={() => void submit()}
        {...(onStop ? { onStop } : {})}
        busy={busy || sending}
        canSubmit={!!text.trim() && !!selection && !!model}
        inputRef={ref}
        autoFocus
        tools={
          <>
            <AttachSnippet onAttach={(snippet) => insert(`\`\`\`\n${snippet.trimEnd()}\n\`\`\``)} />
            <MentionButton onMention={() => insert(text.endsWith(" ") || !text ? "@" : " @")} />
          </>
        }
        controls={
          selection && model ? (
            <ModelPicker
              groups={groupsOf(harnesses)}
              harness={selection.harness}
              model={{ id: model.id, name: modelName(harnesses, selection) }}
              effort={selection.effort}
              efforts={model.efforts.map((value) => ({ value, label: effortLabels[value] }))}
              onSelect={(harness, modelId) => pick(choose(harnesses, selection, harness, modelId))}
              onEffort={(effort) => pick({ ...selection, effort })}
              {...(locked ? { locked: `This chat runs on ${harnessNames[locked.harness]}` } : {})}
            />
          ) : (
            <span className="px-2 text-small text-muted-foreground">
              {list.kind === "loading" ? "Finding harnesses…" : "No model"}
            </span>
          )
        }
      />
      <div className="flex min-w-0 items-center gap-1 px-1">
        <ContextChip icon={<Folder />} label="Home folder" title="Chats run in your home folder on this computer" />
        <span className="flex-1" />
        <ContextChip
          icon={<ShieldCheck />}
          label="Ask before commands"
          title="The agent asks before it runs a command or changes a file"
        />
      </div>
      {notice ? <p className="px-1 text-small text-muted-foreground">{notice}</p> : null}
    </div>
  );
};
