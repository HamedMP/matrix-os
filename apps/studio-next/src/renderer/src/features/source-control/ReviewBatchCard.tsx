import { AgentMark, Button, ChipButton, cx, Icon, IconButton, Pill } from "@matrix-os/studio-ui";
import { Check, Circle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { fileName } from "./model";
import { refreshBatch, sendBatch, useReview } from "./review";
import type { RepoRef } from "./types";

/**
 * 3h.4 Review batch (`3095:50701`): the comments collected on this repo's diffs, the agents to send them to,
 * and after sending, which comments agents have addressed (polled every 15 s while shown).
 */
export interface Recipient { id: string; name: string; harness: string | null }

const POLL_MS = 15_000;

export function ReviewBatchCard({ repo, repoId, recipients }: { repo: RepoRef; repoId: string; recipients: readonly Recipient[] }) {
  const client = useClient();
  const drafts = useReview((state) => state.drafts[repoId]);
  const sent = useReview((state) => state.sent[repoId]);
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const figma = fixtureActive("figma");

  useEffect(() => {
    if (!sent || figma) return;
    const timer = setInterval(() => {
      refreshBatch(client, repo, repoId).catch((error: unknown) => console.warn("[source-control] batch refresh failed", error instanceof Error ? error.name : "unknown"));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [client, figma, repo, repoId, sent]);

  const comments = drafts ?? [];
  if (!comments.length && !sent) return null;
  const targets = picked.filter((id) => recipients.some((recipient) => recipient.id === id));

  const send = async () => {
    if (!targets.length) return;
    setSending(true);
    try {
      const batch = await sendBatch(client, repo, repoId, targets, `Review of ${repo.name}`);
      notify({ tone: "success", title: `Sent ${batch.comments.length} ${batch.comments.length === 1 ? "comment" : "comments"}` });
    } catch (error: unknown) {
      console.warn("[source-control] send batch failed", error instanceof Error ? error.name : "unknown");
      notify({ tone: "error", title: "Couldn’t send the review", body: "Your comments are still here." });
    } finally {
      setSending(false);
    }
  };

  const rows = sent && !comments.length
    ? sent.comments.map((comment) => ({ id: comment.id, where: `${fileName(comment.path)}:${comment.line ?? ""}`, body: comment.body, done: comment.addressedBy !== null }))
    : comments.map((comment) => ({ id: comment.id, where: `${fileName(comment.path)}:${comment.line}`, body: comment.body, done: false }));
  const addressed = sent?.comments.filter((comment) => comment.addressedBy) ?? [];

  return (
    <div role="region" aria-label="Review batch" className="flex w-[420px] max-w-full flex-col rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-float)]">
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <span className="type-body-medium text-text-primary">Review batch</span>
        <Pill tone="info">{rows.length} {rows.length === 1 ? "comment" : "comments"}</Pill>
        <span className="flex-1" />
        <IconButton
          icon={X}
          label={sent && !comments.length ? "Close" : "Discard review"}
          onClick={() => {
            if (sent && !comments.length) useReview.getState().setSent(repoId, null);
            else useReview.setState({ drafts: { ...useReview.getState().drafts, [repoId]: [] } });
          }}
        />
      </div>
      <ul className="flex max-h-56 flex-col gap-2 overflow-auto px-3.5 pb-2.5">
        {rows.map((row) => (
          <li key={row.id} className="flex items-start gap-2.5">
            <Icon icon={row.done ? Check : Circle} size={14} className={cx("mt-0.5 shrink-0", row.done ? "text-status-done" : "text-text-faint")} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="type-mono truncate text-text-faint">{row.where}</span>
              <span className="type-small line-clamp-2 text-text-primary">{row.body}</span>
            </div>
            {!sent || comments.length ? <IconButton icon={X} label="Remove comment" onClick={() => useReview.getState().remove(repoId, row.id)} /> : null}
          </li>
        ))}
      </ul>
      {comments.length ? (
        <div className="flex items-center gap-1.5 border-t border-border-default px-3.5 py-2.5">
          <span className="type-small shrink-0 text-text-muted">Send to</span>
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {recipients.length ? recipients.slice(0, 6).map((recipient) => (
              <ChipButton
                key={recipient.id}
                lead={recipient.harness ? <AgentMark agent={recipient.harness} size={16} /> : undefined}
                label={recipient.name}
                selected={targets.includes(recipient.id)}
                onClick={() => setPicked((was) => (was.includes(recipient.id) ? was.filter((id) => id !== recipient.id) : [...was, recipient.id]))}
              />
            )) : <span className="type-small text-text-faint">No agents running on {repo.computer === "primary" ? "this computer" : "that computer"}</span>}
          </div>
          <Button size="sm" variant="primary" loading={sending} disabled={!targets.length} onClick={() => void send()}>Send batch</Button>
        </div>
      ) : null}
      {sent && !comments.length ? (
        <div className="type-small border-t border-border-default px-3.5 py-2 text-tint-text-done">
          {addressed.length
            ? `${addressed.length} of ${sent.comments.length} addressed by ${addressed[0]!.addressedBy!.name}${addressed[0]!.addressedCommit ? ` in ${addressed[0]!.addressedCommit.slice(0, 7)}` : ""}`
            : `Sent to ${sent.recipients.map((recipient) => recipient.name).join(", ")}`}
        </div>
      ) : null}
    </div>
  );
}
