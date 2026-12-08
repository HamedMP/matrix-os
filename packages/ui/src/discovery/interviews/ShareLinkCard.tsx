import { useCallback, useEffect, useState } from "react";
import { Copy, Link2, Pause, Play } from "lucide-react";
import type { Interview } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

type LinkList = Awaited<ReturnType<DiscoveryClient["links"]["list"]>>;
const EXPIRY_DAYS = [1, 3, 7, 14, 30] as const;

export function publicTalkUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, "")}/talk/${slug}`;
}

/** 78.3 Share a link: one public link per interview (email code required), expiring in 1–30 days. */
export function ShareLinkCard({ client, programmeId, interview, origin }: { client: DiscoveryClient; programmeId: string; interview: Interview; origin: string }) {
  const [links, setLinks] = useState<LinkList | null>(null);
  const [days, setDays] = useState<number>(14);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = interview.status === "published" && interview.draft.audience.publicLink;

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setLinks(await client.links.list(programmeId, interview.id, signal));
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programmeId, interview.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      if (done) setNotice(done);
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const current = links?.items.find((l) => l.status !== "expired") ?? null;
  return (
    <section className="mdisc-card mdisc-share">
      <h3>Share a link</h3>
      {!allowed ? (
        <p className="mdisc-muted">Turn on “Also allow a public link” in the interview to share one.</p>
      ) : links && !links.available ? (
        <p className="mdisc-muted">Public links need this computer to be connected to your Matrix account.</p>
      ) : current ? (
        <>
          <div className="mdisc-inline-add">
            <input readOnly aria-label="Public link" value={publicTalkUrl(origin, current.slug)} />
            <button type="button" className="mdisc-icon" aria-label="Copy link" onClick={() => void navigator.clipboard?.writeText(publicTalkUrl(origin, current.slug)).then(() => setNotice("Link copied"), () => setError("Copy did not work. Select the link and copy it."))}><Copy size={14} /></button>
          </div>
          <p className="mdisc-muted">{current.status === "paused" ? "Paused" : "Active"} · people verify with an email code · expires {new Date(current.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</p>
          {current.status === "paused"
            ? <button type="button" className="mdisc-button" disabled={busy} onClick={() => void act(() => client.links.setStatus(programmeId, interview.id, current.slug, "active"), "Link is live again")}><Play size={14} aria-hidden="true" /> Resume link</button>
            : <button type="button" className="mdisc-button" disabled={busy} onClick={() => void act(() => client.links.setStatus(programmeId, interview.id, current.slug, "paused"), "Link paused")}><Pause size={14} aria-hidden="true" /> Pause link</button>}
        </>
      ) : (
        <div className="mdisc-invite-foot">
          <label className="mdisc-field mdisc-inline"><span>Link expires</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY_DAYS.map((d) => <option key={d} value={d}>In {d} {d === 1 ? "day" : "days"}</option>)}</select>
          </label>
          <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={busy || !links} onClick={() => void act(() => client.links.create(programmeId, interview.id, days), "Link created")}><Link2 size={14} aria-hidden="true" /> Create link</button>
        </div>
      )}
      {notice ? <p className="mdisc-muted" role="status">{notice}</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
    </section>
  );
}
