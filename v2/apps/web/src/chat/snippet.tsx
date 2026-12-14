import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Popover } from "@mos/ui/components/popover";
import { AtSign, Paperclip } from "lucide-react";
import { useState } from "react";

export const AttachSnippet = ({ onAttach }: { onAttach: (text: string) => void }) => {
  const [text, setText] = useState("");
  return (
    <Popover
      title="Attach text or code"
      side="top"
      trigger={
        <Button variant="ghost" size="icon" aria-label="Attach text or code">
          <Paperclip />
        </Button>
      }
    >
      <textarea
        aria-label="Snippet"
        rows={6}
        maxLength={60_000}
        value={text}
        placeholder="Paste a snippet…"
        onChange={(event) => setText(event.target.value)}
        className="w-full resize-none rounded-md border border-input bg-card px-2.5 py-2 font-mono text-mono text-foreground outline-none placeholder:text-faint-foreground focus-visible:border-ring"
      />
      <Button
        variant="primary"
        size="md"
        disabled={!text.trim()}
        onClick={() => {
          onAttach(text);
          setText("");
        }}
      >
        Attach
      </Button>
    </Popover>
  );
};

export const MentionButton = ({ onMention }: { onMention: () => void }) => (
  <IconButton label="Mention a file" icon={<AtSign />} onClick={onMention} tooltipSide="top" />
);
