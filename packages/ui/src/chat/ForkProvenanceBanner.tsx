/** "Forked from <title>" with a link back to the parent (R1, information scent). */
export function ForkProvenanceBanner({ parentTitle, onOpenParent }: { parentTitle: string; onOpenParent?: () => void }) {
  const title = parentTitle.trim() || "another chat";
  return (
    <div className="flex items-center gap-1.5 px-1 py-1 text-xs" style={{ color: "var(--text-secondary)" }} data-testid="fork-provenance">
      <span>Forked from</span>
      {onOpenParent ? (
        <button type="button" onClick={onOpenParent}
          className="truncate font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{ color: "var(--text-primary)" }}>{title}</button>
      ) : <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>{title}</span>}
    </div>
  );
}
