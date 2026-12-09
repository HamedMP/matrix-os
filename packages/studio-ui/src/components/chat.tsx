import { ArrowUp, AtSign, Check, ChevronDown, ChevronRight, CircleX, Copy, ExternalLink, FileCode, Mic, Paperclip, Square, Terminal } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { Kbd, Pill } from "./badges";
import { Button, IconButton } from "./button";
import { Spinner } from "./status";

/** Studio/Message user (3034:640): right-aligned soft bubble, radius 16, chat type 14/22. */
export function MessageUser({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex justify-end", className)}>
      <div className="type-chat max-w-[min(448px,80%)] rounded-[16px] bg-chat-user-bubble px-3.5 py-2.5 whitespace-pre-wrap text-text-primary">{children}</div>
    </div>
  );
}

/**
 * Studio/Message assistant (3034:651): plain text on the canvas, 14/22, meta (copy, model · time)
 * on hover. `metaVisible` keeps the meta row shown, as the chat screens draw it (3b.3, 3b.4).
 */
export function MessageAssistant({ children, meta, onCopy, metaVisible = false, className }: { children: ReactNode; meta?: string; onCopy?(): void; metaVisible?: boolean; className?: string }) {
  return (
    <div className={cx("group flex flex-col gap-1.5", className)}>
      <div className="type-chat text-text-primary">{children}</div>
      {meta || onCopy ? (
        <div className={cx("flex items-center gap-1.5 transition-opacity duration-100", metaVisible ? "" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100")}>
          {onCopy ? <IconButton icon={Copy} label="Copy" onClick={onCopy} /> : null}
          {meta ? <span className="type-caption text-text-faint">{meta}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Studio/Work header (3034:660): "Worked for 1m 12s · 6 steps", toggles the work log.
 * Tool calls sit 14px apart in the thread rhythm (3b.3 Thread: 24 header, 14 gap, 26 rows).
 */
export function WorkLog({ label, count, defaultOpen = true, children }: { label: string; count?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen((was) => !was)} className="flex h-6 items-center gap-1.5 self-start rounded-sm text-text-muted hover:text-text-primary">
        <Icon icon={open ? ChevronDown : ChevronRight} size={12} />
        <span className="type-small-medium">{label}</span>
        {count ? <span className="type-small text-text-faint">{count}</span> : null}
      </button>
      {open ? <div className="flex flex-col gap-3.5 pt-3.5">{children}</div> : null}
    </div>
  );
}

export type ToolCallState = "running" | "done" | "failed";

/** Studio/Tool call (3034:693): 26px work-log row. Verb bold, target mono, duration, state. Click to expand output. */
export function ToolCallRow({ verb, target, duration, state, icon = Terminal, output }: {
  verb: string;
  target: string;
  duration?: string;
  state: ToolCallState;
  icon?: Glyph;
  output?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={output ? open : undefined}
        disabled={!output}
        onClick={() => setOpen((was) => !was)}
        className="flex h-[26px] items-center gap-2 rounded-sm px-1 text-left enabled:hover:bg-surface-hover"
      >
        <GlyphIcon glyph={icon} size={14} className="text-text-muted" />
        <span className="type-small-medium shrink-0 text-text-primary">{verb}</span>
        <span className="type-mono min-w-0 flex-1 truncate text-text-muted">{target}</span>
        {duration ? <span className={cx("type-caption shrink-0", state === "failed" ? "text-status-failed" : "text-text-faint")}>{duration}</span> : null}
        {state === "running" ? <Spinner size={12} /> : state === "done" ? <Icon icon={Check} size={12} className="text-status-done" /> : <Icon icon={CircleX} size={12} className="text-status-failed" />}
      </button>
      {open && output ? <div className="type-mono ml-6 rounded-md bg-surface-sunken px-2.5 py-1.5 whitespace-pre-wrap text-text-muted">{output}</div> : null}
    </div>
  );
}

export interface DiffLine { kind: "context" | "add" | "del"; number: number; text: string }

/** Studio/Diff card (3034:745): header path (mono) +adds −dels, body shows the hunk with tinted lines. */
export function DiffCard({ path, adds, dels, lines, onOpen, className }: { path: string; adds: number; dels: number; lines: ReadonlyArray<DiffLine>; onOpen?(): void; className?: string }) {
  return (
    <div className={cx("overflow-hidden rounded-lg border border-border-default bg-surface-base", className)}>
      <div className="flex h-9 items-center gap-2 border-b border-border-default bg-surface-sunken pr-2 pl-3">
        <Icon icon={FileCode} size={14} className="text-text-muted" />
        <span className="type-mono min-w-0 flex-1 truncate text-text-primary">{path}</span>
        <span className="type-mono-medium text-diff-add-fg">+{adds}</span>
        <span className="type-mono-medium text-diff-del-fg">−{dels}</span>
        {onOpen ? <IconButton icon={ExternalLink} label="Open file" onClick={onOpen} /> : null}
      </div>
      <div className="py-1.5">
        {lines.map((line, index) => (
          <div key={index} className={cx("flex h-5 items-center pr-3", line.kind === "add" ? "bg-diff-add-bg" : line.kind === "del" ? "bg-diff-del-bg" : "")}>
            <span className="type-mono w-11 shrink-0 pr-2 text-right text-text-faint">{line.number}</span>
            <span className={cx("type-mono w-4 shrink-0", line.kind === "add" ? "text-diff-add-fg" : line.kind === "del" ? "text-diff-del-fg" : "text-text-faint")}>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
            <span className={cx("type-mono min-w-0 flex-1 truncate whitespace-pre", line.kind === "add" ? "text-diff-add-fg" : line.kind === "del" ? "text-diff-del-fg" : "text-text-primary")}>{line.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Studio/Approval (3034:783): shown above the composer while a chat waits. The same request
 * also appears as Needs you in the sidebar, toast and Activity. ⌘↵ approves.
 */
export function Approval({ title, command, where, onApprove, onApproveAlways, onDeny, className }: {
  title: string;
  command: string;
  where?: string;
  onApprove(): void;
  onApproveAlways?(): void;
  onDeny(): void;
  className?: string;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onApprove();
    }
  };
  return (
    <div role="group" aria-label={title} onKeyDown={onKeyDown} className={cx("flex flex-col gap-2.5 rounded-xl border border-status-needs-you bg-surface-raised p-3 shadow-[var(--shadow-card)]", className)}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-status-needs-you" />
        <span className="type-body-medium min-w-0 flex-1 text-text-primary">{title}</span>
        <Pill tone="needs-you">Needs you</Pill>
      </div>
      <div className="type-mono rounded-md border border-border-default bg-surface-sunken px-2.5 py-2 break-all text-text-primary">{command}</div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="primary" onClick={onApprove}>Approve</Button>
        {onApproveAlways ? <Button size="sm" variant="secondary" onClick={onApproveAlways}>Approve for this chat</Button> : null}
        <Button size="sm" variant="ghost" onClick={onDeny}>Deny</Button>
        <span className="min-w-0 flex-1" />
        {where ? <span className="type-caption truncate text-text-faint">{where}</span> : null}
        <Kbd>⌘↵</Kbd>
      </div>
    </div>
  );
}

/** Studio/Model trigger (3034:343): harness mark, model, effort (muted), chevron. Lives in the composer bar. */
export function ModelTrigger({ mark, model, effort, onClick, expanded, buttonRef }: {
  mark: ReactNode;
  model: string;
  effort?: string;
  onClick(): void;
  expanded?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={onClick}
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 hover:bg-surface-hover"
    >
      {mark}
      <span className="type-body-medium text-text-primary">{model}</span>
      {effort ? <span className="type-body text-text-muted">{effort}</span> : null}
      <Icon icon={ChevronDown} size={12} className="text-text-muted" />
    </button>
  );
}

export type ComposerState = "idle" | "streaming" | "disabled";

/**
 * Studio/Composer (3034:634): radius 16 card, 14px text, context row below (project, branch,
 * computer, access). Send is disabled until there is text; streaming turns it into Stop.
 * ↵ sends, ⇧↵ adds a line. `attachments` (AttachmentChip) sit above the text.
 */
export function Composer({ value, onChange, onSend, onStop, state = "idle", placeholder = "Ask anything. @ files, / commands", model, attachments, canSendEmpty = false, context, contextEnd, onAttach, onMention, onDictate, autoFocus, className }: {
  value: string;
  onChange(next: string): void;
  onSend(): void;
  onStop?(): void;
  state?: ComposerState;
  placeholder?: string;
  model?: ReactNode;
  /** Files added to the next message (AttachmentChip), drawn above the text. */
  attachments?: ReactNode;
  /** Send works with no text (attachments alone). */
  canSendEmpty?: boolean;
  /** Left side of the context row: ComposerContext items. */
  context?: ReactNode;
  /** Right side of the context row (access policy, privacy). */
  contextEnd?: ReactNode;
  onAttach?(): void;
  onMention?(): void;
  onDictate?(): void;
  autoFocus?: boolean;
  className?: string;
}) {
  const streaming = state === "streaming";
  const disabled = state === "disabled";
  const hasContent = value.trim().length > 0 || canSendEmpty;
  const canSend = !disabled && (streaming || hasContent);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (!disabled && hasContent) onSend();
    }
  };
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <div className={cx("flex flex-col gap-2.5 rounded-[16px] border bg-surface-raised pt-3 pr-2.5 pb-2.5 pl-3.5 shadow-[var(--shadow-card)] focus-within:border-border-strong", value ? "border-border-strong" : "border-border-default")}>
        {attachments ? <div className="-ml-0.5 flex flex-wrap gap-1.5">{attachments}</div> : null}
        <textarea
          aria-label="Message"
          value={value}
          rows={1}
          disabled={disabled}
          autoFocus={autoFocus}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="type-chat field-sizing-content max-h-60 min-h-[22px] w-full resize-none bg-transparent text-text-primary outline-none placeholder:text-text-faint focus-visible:outline-none disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1">
          <IconButton size="md" icon={Paperclip} label="Attach" onClick={onAttach} disabled={disabled || !onAttach} />
          <IconButton size="md" icon={AtSign} label="Mention a file" onClick={onMention} disabled={disabled || !onMention} />
          <span className="min-w-0 flex-1" />
          {model}
          {/* No dictation where voice isn't available: a mic that does nothing is noise. */}
          {onDictate ? <IconButton size="md" icon={Mic} label="Dictate" onClick={onDictate} disabled={disabled} /> : null}
          <button
            type="button"
            aria-label={streaming ? "Stop" : "Send"}
            disabled={!canSend}
            onClick={() => (streaming ? onStop?.() : onSend())}
            className={cx(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-[14px] transition-colors duration-100",
              canSend ? "bg-action-primary text-action-primary-fg hover:opacity-90" : "bg-border-strong text-surface-base",
            )}
          >
            {streaming ? <Icon icon={Square} size={12} /> : <Icon icon={ArrowUp} size={14} />}
          </button>
        </div>
      </div>
      {context || contextEnd ? (
        <div className="flex items-center gap-3.5 px-2">
          {context}
          <span className="min-w-0 flex-1" />
          {contextEnd}
        </div>
      ) : null}
    </div>
  );
}

/** One item in the composer context row: 12px glyph + 11px muted label; a button when clickable. */
export function ComposerContext({ icon, label, onClick, title }: { icon: Glyph; label: string; onClick?(): void; title?: string }) {
  const body = (
    <>
      <GlyphIcon glyph={icon} size={12} />
      <span className="type-caption whitespace-nowrap">{label}</span>
    </>
  );
  return onClick ? (
    <button type="button" title={title} onClick={onClick} className="flex items-center gap-1 rounded-sm text-text-muted hover:text-text-primary">
      {body}
    </button>
  ) : (
    <span title={title} className="flex items-center gap-1 text-text-muted">
      {body}
    </span>
  );
}
