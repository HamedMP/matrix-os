"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { MatrixClientError, type MatrixClient } from "@matrix-os/client";
import { summarizeRemovals, type RunShareReview, type RunSharePublished } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { Switch } from "../studio/primitives/Switch.js";

/**
 * Share review (spec 2793 R-SHR-2; L9.1 dialog pattern until the review frame
 * is drawn, Q13). Leads with the removal summary; each step can be removed;
 * "Show my name" picks the byline. Nothing is public until Publish, which is
 * not optimistic. After publishing: the link, Copy, and Revoke.
 */
export interface RunShareDialogProps {
  client: Pick<MatrixClient["growth"]["runShares"], "preview" | "publish" | "revoke">;
  runRef: string;
  onClose: () => void;
}

type Phase =
  | { kind: "loading" }
  | { kind: "review"; preview: RunShareReview }
  | { kind: "published"; published: RunSharePublished; error?: string }
  | { kind: "revoked" }
  | { kind: "error"; message: string; reviewAgain: boolean };

const styles = {
  title: { margin: 0, fontSize: "1rem", fontWeight: 600 },
  summary: { margin: "6px 0 12px", fontSize: "0.8125rem", color: "var(--studio-text-muted)" },
  steps: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" },
  step: { display: "flex", alignItems: "flex-start", gap: 8, fontSize: "0.8125rem" },
  removed: { textDecoration: "line-through", opacity: 0.45 },
  remove: { marginLeft: "auto", flexShrink: 0 },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 14, fontSize: "0.8125rem" },
  link: { fontFamily: "var(--studio-font-mono)", fontSize: "0.8125rem", wordBreak: "break-all", userSelect: "all" },
  error: { margin: "8px 0 12px", fontSize: "0.8125rem", color: "var(--studio-tint-text-failed)" },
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

function reviewError(error: unknown, publishing: boolean): Extract<Phase, { kind: "error" }> {
  const code = error instanceof MatrixClientError ? error.code : "unavailable";
  if (code === "denied") {
    return {
      kind: "error", reviewAgain: false,
      message: publishing
        ? "Couldn't publish this page. Check your active links in Shared links."
        : "This run can’t be shared. Runs with private Google data are blocked.",
    };
  }
  if (publishing && (code === "conflict" || code === "not_found")) {
    return { kind: "error", message: "This review changed or expired. Review the latest snapshot before publishing.", reviewAgain: true };
  }
  if (code === "not_found") {
    return { kind: "error", message: "This run isn't available to share anymore.", reviewAgain: false };
  }
  return {
    kind: "error", reviewAgain: true,
    message: publishing ? "Couldn't confirm publication. Check Shared links before trying again." : "Couldn't prepare the share.",
  };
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
        <Button tone="studio" variant="secondary" disabled={revoking || sharing} onClick={onRevoke}>Remove page</Button>
        {canShare && <Button tone="studio" variant="secondary" disabled={revoking || sharing} onClick={() => { void shareLink(); }}>Share link</Button>}
        <Button tone="studio" onClick={() => { void copyLink(); }}>{copied ? "Copied" : "Copy link"}</Button>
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
  const [reviewAttempt, setReviewAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void client.preview({ runRef }, { signal: controller.signal }).then(
      (preview) => { if (!controller.signal.aborted) setPhase({ kind: "review", preview }); },
      (error: unknown) => { if (!controller.signal.aborted) setPhase(reviewError(error, false)); },
    );
    return () => controller.abort();
  }, [client, runRef, reviewAttempt]);

  function reviewAgain() {
    setPhase({ kind: "loading" });
    setRemoved(new Set());
    setShowName(false);
    setReviewAttempt((attempt) => attempt + 1);
  }

  async function publish() {
    if (pending || phase.kind !== "review" || phase.preview.runRef !== runRef) return;
    setPending(true);
    try {
      const { reviewId } = phase.preview;
      const published = await client.publish({ runRef, reviewId, removeSteps: [...removed].sort((a, b) => a - b), showName });
      setPhase({ kind: "published", published });
    } catch (error: unknown) {
      setPhase(reviewError(error, true));
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setPending(true);
    try {
      await client.revoke({ id });
      setPhase({ kind: "revoked" });
    } catch (error: unknown) {
      console.warn("[growth] revoke failed", error instanceof Error ? error.name : "unknown");
      setPhase((current) => current.kind === "published" ? { ...current, error: "Couldn't remove the page. Try again." } : current);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog tone="studio" open onClose={onClose} aria-label="Share what it did">
      <div data-testid="growth-run-share-dialog">
        <h2 style={styles.title}>Share what it did</h2>
        {phase.kind === "loading" ? <p style={styles.summary}>Removing private details…</p> : null}
        {phase.kind === "error" ? (
          <>
            <p role="alert" style={styles.error}>{phase.message}</p>
            {phase.reviewAgain ? <Button tone="studio" variant="secondary" onClick={reviewAgain}>Review again</Button> : null}
          </>
        ) : null}
        {phase.kind === "review" ? (
          <>
            <p style={styles.summary}>Removed before anyone sees it: {summarizeRemovals(phase.preview.snapshot.removals)}</p>
            <ol style={styles.steps}>
              {keyedSteps(phase.preview.snapshot.steps).map(({ key, text: step, index }) => {
                const isRemoved = removed.has(index);
                return (
                  <li key={key} style={styles.step}>
                    <span style={isRemoved ? styles.removed : undefined}>{step}</span>
                    <Button
                      tone="studio"
                      variant="ghost"
                      size="sm"
                      style={styles.remove}
                      aria-label={isRemoved ? `Keep step ${index + 1}` : `Remove step ${index + 1}`}
                      onClick={() => setRemoved((current) => {
                        const next = new Set(current);
                        if (next.has(index)) next.delete(index); else next.add(index);
                        return next;
                      })}
                    >
                      {isRemoved ? "Undo" : "×"}
                    </Button>
                  </li>
                );
              })}
            </ol>
            <div style={styles.row}>
              <span>Show my name</span>
              <Switch checked={showName} onCheckedChange={setShowName} label="Show my name" />
            </div>
            <div style={styles.row}>
              <Button tone="studio" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button
                tone="studio"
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
          <>
            <PublishedRunShare url={phase.published.url} revoking={pending} onRevoke={() => { void revoke(phase.published.id); }} />
            {phase.error ? <p role="alert" style={styles.error}>{phase.error}</p> : null}
          </>
        )}
        {phase.kind === "revoked" ? <p style={styles.summary}>The page is gone. Its link now shows "not available".</p> : null}
      </div>
    </Dialog>
  );
}
