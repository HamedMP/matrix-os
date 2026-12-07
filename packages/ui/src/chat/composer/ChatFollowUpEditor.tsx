import { useId, useState, type ReactNode } from "react";
import type { ChatFollowUpDraft } from "@matrix-os/contracts";

export function useChatFollowUpDraft(
  suggestion: ChatFollowUpDraft | undefined,
  scope: string,
  eligible: boolean,
  insert: (text: string) => boolean,
) {
  const [dismissed, setDismissed] = useState<string>();
  const key = suggestion && JSON.stringify([scope, suggestion.messageId]);
  const text = eligible && key !== dismissed ? suggestion?.text : undefined;
  if (!text || !key) return undefined;
  return {
    text,
    accept() {
      if (!insert(text)) return false;
      setDismissed(key);
      return true;
    },
    dismiss() { setDismissed(key); },
  };
}

export function ChatFollowUpEditor({
  children,
  suggestion,
}: {
  children: ReactNode;
  suggestion: ReturnType<typeof useChatFollowUpDraft>;
}) {
  const textId = useId();
  return (
    <div className="matrix-chat-follow-up-editor" onKeyDownCapture={event => {
      if (!suggestion || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
        || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
        || !(event.target instanceof Element) || !event.target.closest('[data-slot="prompt-input-content"]')) return;
      if (event.key === "Escape") suggestion.dismiss();
      else if (event.key !== "Tab" || !suggestion.accept()) return;
      event.preventDefault();
      event.stopPropagation();
    }}>
      {children}
      {suggestion ? (
        <button type="button" className="matrix-chat-follow-up"
          aria-label="Use suggested reply" aria-describedby={textId}
          onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
          onClick={suggestion.accept}>
          <span id={textId}>{suggestion.text}</span>
          <kbd aria-hidden="true">Tab</kbd>
        </button>
      ) : null}
    </div>
  );
}
