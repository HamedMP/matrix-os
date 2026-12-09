import { BookOpen, Brain, Ellipsis, FileDiff, FilePen, FileText, GitPullRequest, Globe, Image, ListChecks, PanelRight, Search, Square, Terminal, Users, Wrench } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import {
  AttachmentChip, Button, DiffCard, ErrorBanner, Icon, IconButton, MessageAssistant, MessageUser, Pill, SegmentedControl, ToolCallRow, WorkLog, type Glyph,
} from "@matrix-os/studio-ui";
import type { CanonicalChatFailureActionKind } from "@matrix-os/contracts";
import type { ToolKind, TranscriptItem } from "./transcript";

/**
 * Presentational chat (Figma 3b.2 – 3b.5): a 40px header, a 720px thread centred in the card
 * with a 14px rhythm, and the composer docked 14px above the bottom. Live and fixture chats
 * both render through this; all behaviour comes in as props.
 */
export function ChatHeader({ title, subtitle, onChanges, onTerminal, onPanel, end, strong = false, onTitleMenu }: {
  title: string;
  subtitle?: string;
  onChanges(): void;
  onTerminal(): void;
  onPanel(): void;
  /** Replaces the default header actions (master chat scope switch). */
  end?: ReactNode;
  /** Master chat (5.1): bold title, muted subtitle. */
  strong?: boolean;
  /** Right-click on the title opens the chat's menu (L10.1). */
  onTitleMenu?(point: { x: number; y: number }): void;
}) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-2 pr-2 pl-4">
      <h1
        className={`${strong ? "type-body-strong" : "type-body-medium"} shrink-0 truncate text-text-primary`}
        onContextMenu={onTitleMenu ? (event) => { event.preventDefault(); onTitleMenu({ x: event.clientX, y: event.clientY }); } : undefined}
      >
        {title}
      </h1>
      {subtitle ? <span className={`type-small min-w-0 truncate ${strong ? "text-text-muted" : "text-text-faint"}`}>{subtitle}</span> : null}
      <span className="min-w-0 flex-1" />
      {end ?? (
        <>
          <IconButton icon={FileDiff} label="Changes" onClick={onChanges} />
          <IconButton icon={Terminal} label="Open a terminal here" onClick={onTerminal} />
          <IconButton icon={PanelRight} label="Chat history" onClick={onPanel} />
        </>
      )}
    </header>
  );
}

/** 5.1 scope switch: Global / this computer / a project, then "…". */
export function MasterScopeSwitch({ value, options, onChange, onMore, moreRef }: {
  value: string;
  options: ReadonlyArray<{ value: string; label: string; icon: Glyph }>;
  onChange(scope: string): void;
  onMore(): void;
  moreRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <>
      <SegmentedControl size="lg" label="Master chat scope" value={value} options={options} onChange={onChange} className="mr-1.5 border border-border-default" />
      <IconButton ref={moreRef} icon={Ellipsis} label="More" onClick={onMore} />
    </>
  );
}

/** 5.1 "Sees": what the master chat can see, as quiet pills above the thread. */
export function SeesRow({ items }: { items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex h-[18px] items-center gap-1.5">
      <span className="type-small text-text-faint">Sees</span>
      {items.map((item) => <Pill key={item}>{item}</Pill>)}
    </div>
  );
}

const TOOL_GLYPH: Record<ToolKind, Glyph> = {
  read: FileText, search: Search, command: Terminal, edit: FilePen, web: Globe, think: Brain, plan: ListChecks, delegate: Users, image: Image, tool: Wrench,
};

/** Assistant text: paragraphs kept, `code` spans in mono. No HTML from the server is ever rendered. */
function RichText({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap break-words">
      {text.split(/(`[^`\n]{1,400}`)/g).map((part, index) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`")
          ? <code key={index} className="type-mono-13 rounded-sm bg-surface-sunken px-1 py-px">{part.slice(1, -1)}</code>
          : <Fragment key={index}>{part}</Fragment>)}
    </div>
  );
}

export function Thread({ items, onAction, onCopy, onOpenFile, header, footer, userStart = false }: {
  items: readonly TranscriptItem[];
  /** Master chat (5.1): your messages sit on the left with the replies. */
  userStart?: boolean;
  onAction(kind: CanonicalChatFailureActionKind, turnId: string): void;
  onCopy(text: string): void;
  onOpenFile(path: string): void;
  /** Above the first message (the master chat's "Sees" row). */
  header?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={`mx-auto flex w-full max-w-[720px] flex-col gap-3.5 pb-3 ${header ? "pt-6" : "pt-5"}`}>
      {header}
      {items.map((item) => {
        switch (item.kind) {
          case "user":
            return (
              <Fragment key={item.id}>
                {item.text ? <MessageUser {...(userStart ? { className: "justify-start!" } : {})}>{item.text}</MessageUser> : null}
                {item.attachments?.length ? (
                  <div className={`flex flex-wrap gap-1.5 ${userStart ? "justify-start" : "justify-end"}`}>
                    {item.attachments.map((attachment) => <AttachmentChip key={attachment.id} name={attachment.label} image={attachment.image} />)}
                  </div>
                ) : null}
              </Fragment>
            );
          case "work":
            return (
              <WorkLog key={`${item.id}:${item.running ? "live" : "done"}`} label={item.label} count={item.count} defaultOpen={item.running}>
                {item.steps.map((step) => (
                  <ToolCallRow key={step.id} verb={step.verb} target={step.target} state={step.state} icon={TOOL_GLYPH[step.tool]}
                    {...(step.duration ? { duration: step.duration } : {})} {...(step.output ? { output: step.output } : {})} />
                ))}
              </WorkLog>
            );
          case "assistant":
            return (
              <MessageAssistant key={item.id} metaVisible {...(item.meta ? { meta: item.meta } : {})} onCopy={() => onCopy(item.text)}>
                <RichText text={item.text} />
              </MessageAssistant>
            );
          case "diff":
            return <DiffCard key={item.id} path={item.path} adds={item.adds} dels={item.dels} lines={item.lines} onOpen={() => onOpenFile(item.path)} />;
          case "notice":
            // A stop is the user's own choice: a quiet line, not a failure banner.
            if (item.tone === "stopped") {
              return (
                <span key={item.id} className="type-small flex h-6 items-center gap-1.5 text-text-muted">
                  <Icon icon={Square} size={12} />
                  {item.message}
                  {item.actions.map((action) => (
                    <Button key={action.kind} size="sm" variant="ghost" className="ml-1" onClick={() => onAction(action.kind, item.turnId)}>{action.label}</Button>
                  ))}
                </span>
              );
            }
            return (
              <ErrorBanner
                key={item.id}
                className="min-h-10"
                message={item.message}
                action={item.actions.length ? (
                  <span className="flex gap-1.5">
                    {item.actions.map((action) => (
                      <Button key={action.kind} size="sm" variant="outline" onClick={() => onAction(action.kind, item.turnId)}>{action.label}</Button>
                    ))}
                  </span>
                ) : undefined}
              />
            );
        }
      })}
      {footer}
    </div>
  );
}

/** Keeps the thread pinned to the bottom while new content streams in, unless the user scrolled up. */
export function useStickToBottom(dependency: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onScroll = () => { pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48; };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [dependency]);
  return ref;
}

export function ChatLayout({ header, children, dock, empty }: { header: ReactNode; children?: ReactNode; dock: ReactNode; empty?: boolean }) {
  const scroller = useStickToBottom(children);
  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
        {header}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 overflow-auto px-6 pt-6 pb-[120px]">{dock}</div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      {header}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-6">{children}</div>
      <div className="mx-auto w-full max-w-[768px] shrink-0 px-6 pb-3.5">{dock}</div>
    </div>
  );
}

/** 3b.2 hero: headline, the no-project escape, then the composer and starter suggestions. */
export function NewChatHero({ project, onNoProject, composer, onSuggestion }: {
  project?: string;
  onNoProject?(): void;
  composer: ReactNode;
  onSuggestion(text: string): void;
}) {
  return (
    <>
      <h2 className="type-display text-center whitespace-nowrap text-text-primary">{project ? `What should we build in ${project}?` : "What should we work on?"}</h2>
      {project && onNoProject ? (
        <button type="button" onClick={onNoProject} className="type-body rounded-sm text-text-muted hover:text-text-primary">or start a chat without a project</button>
      ) : <span className="type-body text-text-muted">Pick a model below, then ask.</span>}
      <span aria-hidden className="h-1.5 w-px" />
      <div className="w-[720px] max-w-full">{composer}</div>
      <div className="flex items-start justify-center gap-2">
        <Button size="sm" variant="outline" icon={Wrench} onClick={() => onSuggestion("Fix the failing tests")}>Fix failing tests</Button>
        <Button size="sm" variant="outline" icon={BookOpen} onClick={() => onSuggestion("Explain this repo")}>Explain this repo</Button>
        <Button size="sm" variant="outline" icon={GitPullRequest} onClick={() => onSuggestion("Review my last PR")}>Review my last PR</Button>
      </div>
    </>
  );
}
