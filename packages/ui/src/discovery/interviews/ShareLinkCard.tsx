import { useCallback, useEffect, useState } from "react";
import { Copy, Link2, Pause, Play } from "lucide-react";
import type { Interview } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { publicTalkUrl } from "./talk-url.js";

type LinkList = Awaited<ReturnType<DiscoveryClient["links"]["list"]>>;
type Link = LinkList["items"][number];
const EXPIRY_DAYS = [1, 3, 7, 14, 30] as const;

/** 78.3 Share a link: one public link per interview (email code required), expiring in 1–30 days. */
export function ShareLinkCard({ client, programmeId, interview, origin }: { client: DiscoveryClient; programmeId: string; interview: Interview; origin: string }) {
  const [links, setLinks] = useState<LinkList | null>(null);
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

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setNotice(done);
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const current = links?.items.find((l) => l.status !== "expired") ?? null;
  let body: React.ReactNode;
  if (!allowed) body = <p className="mdisc-muted">Turn on “Also allow a public link” in the interview to share one.</p>;
  else if (links && !links.available) body = <p className="mdisc-muted">Public links need this computer to be connected to your Matrix account.</p>;
  else if (current) body = <ActiveLink link={current} origin={origin} busy={busy} onStatus={(status) => void act(() => client.links.setStatus(programmeId, interview.id, current.slug, status), status === "paused" ? "Link paused" : "Link is live again")} onNotice={setNotice} onError={setError} />;
  else body = <CreateLink busy={busy || !links} onCreate={(days) => void act(() => client.links.create(programmeId, interview.id, days), "Link created")} />;
  return (
    <section className="mdisc-card mdisc-share">
      <h3>Share a link</h3>
      {body}
      {notice ? <p className="mdisc-muted" role="status">{notice}</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
    </section>
  );
}

function ActiveLink({ link, origin, busy, onStatus, onNotice, onError }: { link: Link; origin: string; busy: boolean; onStatus: (status: "active" | "paused") => void; onNotice: (text: string) => void; onError: (text: string) => void }) {
  const url = publicTalkUrl(origin, link.slug);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      onNotice("Link copied");
    } catch (cause: unknown) {
      console.warn("[discover] copy failed", cause instanceof Error ? cause.name : "UnknownError");
      onError("Copy did not work. Select the link and copy it.");
    }
  };
  const expires = new Date(link.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return (
    <>
      <div className="mdisc-inline-add">
        <input readOnly aria-label="Public link" value={url} />
        <button type="button" className="mdisc-icon" aria-label="Copy link" onClick={() => void copy()}><Copy size={14} /></button>
      </div>
      <p className="mdisc-muted">{link.status === "paused" ? "Paused" : "Active"} · people verify with an email code · expires {expires}</p>
      {link.status === "paused"
        ? <button type="button" className="mdisc-button" disabled={busy} onClick={() => onStatus("active")}><Play size={14} aria-hidden="true" /> Resume link</button>
        : <button type="button" className="mdisc-button" disabled={busy} onClick={() => onStatus("paused")}><Pause size={14} aria-hidden="true" /> Pause link</button>}
    </>
  );
}

function CreateLink({ busy, onCreate }: { busy: boolean; onCreate: (days: number) => void }) {
  const [days, setDays] = useState<number>(14);
  return (
    <div className="mdisc-invite-foot">
      <label className="mdisc-field mdisc-inline"><span>Link expires</span>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY_DAYS.map((d) => <option key={d} value={d}>In {d} {d === 1 ? "day" : "days"}</option>)}</select>
      </label>
      <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={busy} onClick={() => onCreate(days)}><Link2 size={14} aria-hidden="true" /> Create link</button>
    </div>
  );
}
