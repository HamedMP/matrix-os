"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { summarizeRemovals, type RunSharePreview, type RunSharePublished } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { GrowthClientError, type GatewayGrowthClient } from "./growth-client.js";

/**
 * Share review (spec 2793 R-SHR-2; L9.1 dialog pattern until the review frame
 * is drawn, Q13). Leads with the removal summary; each step can be removed;
 * "Show my name" picks the byline. Nothing is public until Publish, which is
 * not optimistic. After publishing: the link, Copy, and Revoke.
 */
export interface RunShareDialogProps {
  client: Pick<GatewayGrowthClient, "previewRunShare" | "publishRunShare" | "revokeRunShare">;
  runRef: string;
  onClose: () => void;
}

type Phase =
  | { kind: "loading" }
  | { kind: "review"; preview: RunSharePreview }
  | { kind: "published"; published: RunSharePublished }
  | { kind: "revoked" }
  | { kind: "error"; message: string };

const styles = {
  title: { margin: 0, fontSize: "1rem", fontWeight: 600 },
  summary: { margin: "6px 0 12px", fontSize: "0.8125rem", opacity: 0.75 },
  steps: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" },
  step: { display: "flex", alignItems: "flex-start", gap: 8, fontSize: "0.8125rem" },
  removed: { textDecoration: "line-through", opacity: 0.45 },
  remove: { marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: "inherit", opacity: 0.6, font: "inherit" },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 14, fontSize: "0.8125rem" },
  link: { fontFamily: "var(--matrix-font-mono, monospace)", fontSize: "0.8125rem", wordBreak: "break-all", userSelect: "all" },
  error: { margin: "8px 0 0", fontSize: "0.8125rem", color: "var(--matrix-destructive)" },
} satisfies Record<string, CSSProperties>;

/** Stable keys for a fixed preview: the text plus its occurrence number among equal steps. */
function keyedSteps(steps: readonly string[]): Array<{ key: string; text: string; index: number }> {
  const seen = new Map<string, number>();
  return steps.map((text, index) => {
    const occurrence = (seen.get(text) ?? 0) + 1;
    seen.set(text, occurrence);
    return { key: `${occurrence}:${text}`, text, index };
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof GrowthClientError && error.code === "forbidden") return "This run can't be shared: it includes private Google data or you have 50 active shares.";
  if (error instanceof GrowthClientError && error.code === "not_found") return "This run isn't available to share anymore.";
  return "Couldn't prepare the share. Try again.";
}

function PublishedRunShare({ url, revoking, onRevoke }: { url: string; revoking: boolean; onRevoke: () => void }) {
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareNotice, setShareNotice] = useState("");
  const canShare = typeof navigator.share === "function" && (navigator.canShare?.({ url }) ?? true);

  async function shareLink() {
    setSharing(true);
    setShareNotice("");
    try {
      await navigator.share({ url });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setShareNotice("Couldn’t open sharing. You can copy the link above.");
      }
    } finally {
      setSharing(false);
    }
  }

  async function copyLink() {
    const manualCopy = "Select and copy the link above.";
    setCopied(false);
    if (!navigator.clipboard?.writeText) {
      setShareNotice(manualCopy);
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setShareNotice("");
      setCopied(true);
    } catch (error) {
      console.warn("Run share clipboard unavailable", error instanceof Error ? error.name : "UnknownError");
      setShareNotice(manualCopy);
    }
  }

  return (
    <>
      <p style={styles.summary}>Anyone with the link can see it. It is not indexed by search engines.</p>
      <p style={styles.link}>{url}</p>
      <div style={{ ...styles.row, flexWrap: "wrap" }}>
        <Button variant="secondary" disabled={revoking || sharing} onClick={onRevoke}>Remove page</Button>
        {canShare && <Button variant="secondary" disabled={revoking || sharing} onClick={() => { void shareLink(); }}>Share link</Button>}
        <Button onClick={() => { void copyLink(); }}>{copied ? "Copied" : "Copy link"}</Button>
      </div>
      {shareNotice && <p role="status" style={styles.summary}>{shareNotice}</p>}
    </>
  );
}

export function RunShareDialog({ client, runRef, onClose }: RunShareDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [removed, setRemoved] = useState<ReadonlySet<number>>(() => new Set());
  const [showName, setShowName] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.previewRunShare({ runRef })
      .then((preview) => { if (!cancelled) setPhase({ kind: "review", preview }); })
      .catch((error: unknown) => { if (!cancelled) setPhase({ kind: "error", message: errorMessage(error) }); });
    return () => { cancelled = true; };
  }, [client, runRef]);

  async function publish() {
    if (pending) return;
    setPending(true);
    try {
      const published = await client.publishRunShare({ runRef, removeSteps: [...removed].sort((a, b) => a - b), showName });
      setPhase({ kind: "published", published });
    } catch (error: unknown) {
      setPhase({ kind: "error", message: errorMessage(error) });
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setPending(true);
    try {
      await client.revokeRunShare({ id });
      setPhase({ kind: "revoked" });
    } catch (error: unknown) {
      void error;
      setPhase({ kind: "error", message: "Couldn't remove the page. Try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onClose={onClose} aria-label="Share what it did">
      <div data-testid="growth-run-share-dialog">
        <h2 style={styles.title}>Share what it did</h2>
        {phase.kind === "loading" ? <p style={styles.summary}>Removing private details…</p> : null}
        {phase.kind === "error" ? <p role="alert" style={styles.error}>{phase.message}</p> : null}
        {phase.kind === "review" ? (
          <>
            <p style={styles.summary}>Removed before anyone sees it: {summarizeRemovals(phase.preview.snapshot.removals)}</p>
            <ol style={styles.steps}>
              {keyedSteps(phase.preview.snapshot.steps).map(({ key, text: step, index }) => {
                const isRemoved = removed.has(index);
                return (
                  <li key={key} style={styles.step}>
                    <span style={isRemoved ? styles.removed : undefined}>{step}</span>
                    <button
                      type="button"
                      style={styles.remove}
                      aria-label={isRemoved ? `Keep step ${index + 1}` : `Remove step ${index + 1}`}
                      onClick={() => setRemoved((current) => {
                        const next = new Set(current);
                        if (next.has(index)) next.delete(index); else next.add(index);
                        return next;
                      })}
                    >
                      {isRemoved ? "Undo" : "×"}
                    </button>
                  </li>
                );
              })}
            </ol>
            <label style={styles.row}>
              <span>Show my name</span>
              <input type="checkbox" role="switch" checked={showName} onChange={(event) => setShowName(event.target.checked)} />
            </label>
            <div style={styles.row}>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button
                onClick={() => { void publish(); }}
                disabled={pending || removed.size >= phase.preview.snapshot.steps.length}
                aria-busy={pending}
              >
                {pending ? "Publishing…" : "Publish"}
              </Button>
            </div>
          </>
        ) : null}
        {phase.kind === "published" && (
          <PublishedRunShare url={phase.published.url} revoking={pending} onRevoke={() => { void revoke(phase.published.id); }} />
        )}
        {phase.kind === "revoked" ? <p style={styles.summary}>The page is gone. Its link now shows "not available".</p> : null}
      </div>
    </Dialog>
  );
}
