/** Three-dot "assistant is working" indicator under the Web transcript. */
export function ChatBusyIndicator() {
  return (
    <div className="flex items-center gap-2.5 text-sm text-muted-foreground py-1">
      <div className="flex gap-1">
        <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "0ms" }} />
        <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "150ms" }} />
        <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "300ms" }} />
      </div>
    </div>
  );
}
