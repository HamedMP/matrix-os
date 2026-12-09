import { useState } from "react";
import { ArrowRight, Award, CheckCheck, Copy, Link2, Lock } from "lucide-react";
import type { AcademyClient } from "@matrix-os/client";
import type { Certificate, TrackSummary } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { longDate } from "./format.js";
import { IconTile, TrackCard } from "./parts.js";

function CertificateCard({ cert }: { cert: Certificate }) {
  return (
    <div className="ac-cert" data-testid="certificate-card">
      <IconTile icon={Award} size="lg" tone="done" />
      <span className="sx-stat-label">Matrix Academy · Certificate</span>
      <h3 className="ac-h2">{cert.trackTitle}</h3>
      <span className="ac-strong">{cert.holderName}</span>
      <span className="sx-meta">{longDate(cert.issuedAt)} · {cert.lessonCount} verified lessons</span>
      <span className="sx-mono ac-faint">{cert.state === "published" ? "Published · verify link on" : cert.state === "revoked" ? "Revoked" : "Private · not published"}</span>
    </div>
  );
}

function PublishCard({ cert, busy, onPublish, onUnpublish }: { cert: Certificate; busy: boolean; onPublish: () => void; onUnpublish: () => void }) {
  const published = cert.state === "published";
  const copy = () => {
    if (!cert.verifyUrl) return;
    navigator.clipboard?.writeText(cert.verifyUrl).catch((cause: unknown) => {
      console.warn("[academy] copy failed", cause instanceof Error ? cause.name : "UnknownError");
    });
  };
  return (
    <div className="sx-card">
      <div className="ac-row">
        <Lock aria-hidden size={14} />
        <span className="ac-strong">{published ? "Verify link on" : "Private to you"}</span>
        <InfoTip label="The public page shows only your name, the track and the date." />
        <span className="ac-grow" />
        {published
          ? <Button tone="studio" variant="secondary" size="sm" disabled={busy} onClick={onUnpublish}>Make private</Button>
          : <Button tone="studio" size="sm" disabled={busy || cert.state === "revoked"} onClick={onPublish}><Link2 aria-hidden />Publish link</Button>}
      </div>
      {published && cert.verifyUrl ? (
        <div className="ac-row"><span className="sx-mono ac-grow">{cert.verifyUrl}</span><Button tone="studio" variant="ghost" size="sm" onClick={copy}><Copy aria-hidden />Copy</Button></div>
      ) : null}
      <span className="sx-meta">Shows name, track, date. Revocable anytime.</span>
    </div>
  );
}

function CertificateDetail({ cert, tracks, busy, onPublish, onUnpublish, onShowAll, onOpenTrack, count }: {
  cert: Certificate; tracks: TrackSummary[]; busy: boolean; count: number;
  onPublish: () => void; onUnpublish: () => void; onShowAll: () => void; onOpenTrack: (trackId: string) => void;
}) {
  const next = tracks.filter((track) => track.id !== cert.trackId && track.lessonsDone === 0).slice(0, 2);
  return (
    <div className="ac-split" data-testid="certificate-detail">
      <div className="ac-col" style={{ gap: "var(--studio-space-3)", alignItems: "stretch" }}>
        <h2 className="ac-h2 ac-row" style={{ justifyContent: "center" }}><CheckCheck aria-hidden size={18} className="ac-ok" />{cert.trackTitle} complete</h2>
        <CertificateCard cert={cert} />
        <div className="ac-row" style={{ justifyContent: "center" }}>
          <Button tone="studio" variant="secondary" size="sm" disabled title="PDF export comes later">Download PDF</Button>
          <Button tone="studio" variant="ghost" size="sm" onClick={onShowAll}>All certificates ({count})</Button>
        </div>
      </div>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
        <PublishCard cert={cert} busy={busy} onPublish={onPublish} onUnpublish={onUnpublish} />
        {cert.impact.length > 0 ? (
          <div className="sx-card">
            <span className="sx-card-title">30-day history impact</span>
            <div className="ac-kv">
              {cert.impact.map((row) => (
                <div key={row.label} style={{ display: "contents" }}>
                  <span>{row.label}</span>
                  <span className="ac-row"><span className="ac-faint">{row.before}</span><ArrowRight aria-hidden size={14} className="ac-faint" /><span className="ac-ok">{row.after}</span></span>
                </div>
              ))}
            </div>
            <span className="sx-meta ac-faint">Your runs only. Private to you.</span>
          </div>
        ) : null}
        {next.length > 0 ? (
          <>
            <h2 className="sx-section-title">Next for you</h2>
            <div className="ac-grid-2">{next.map((track) => <TrackCard key={track.id} track={track} recommended onOpen={() => onOpenTrack(track.id)} />)}</div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Certificates (Figma 86.7): private by default; Publish link creates a revocable verify page. */
export function CertificatesView({ client, onOpenTrack }: { client: AcademyClient; onOpenTrack: (trackId: string) => void }) {
  const certs = useSectionResource((signal) => client.certificates.list({ signal }), "academy-certs");
  const tracks = useSectionResource((signal) => client.tracks.list({ signal }), "academy-cert-tracks");
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!certs.data) return certs.status === "error" ? <SectionError title="Certificates unavailable" onRetry={certs.reload} /> : <SectionLoading slow={certs.slow} label="Loading certificates" />;
  if (certs.data.length === 0) return <EmptyState icon={Award} title="No certificates yet" description="Finish a track to earn one." />;

  const write = (action: Promise<Certificate>) => {
    setBusy(true);
    action.catch((cause: unknown) => {
      console.warn("[academy] certificate write failed", cause instanceof Error ? cause.name : "UnknownError");
    }).finally(() => {
      setBusy(false);
      certs.reload();
    });
  };

  if (showAll) {
    return (
      <ul className="ac-list" data-divided="true" aria-label="Certificates">
        {certs.data.map((cert) => (
          <li key={cert.id}>
            <IconTile icon={Award} tone="done" />
            <div className="ac-col ac-grow"><span className="ac-strong">{cert.trackTitle}</span><span className="sx-meta">{longDate(cert.issuedAt)} · {cert.state}</span></div>
            <Button tone="studio" variant="ghost" size="sm" onClick={() => { setSelected(cert.id); setShowAll(false); }}>Open</Button>
          </li>
        ))}
      </ul>
    );
  }
  const cert = certs.data.find((entry) => entry.id === selected) ?? certs.data[0]!;
  return (
    <CertificateDetail cert={cert} tracks={tracks.data ?? []} busy={busy} count={certs.data.length} onOpenTrack={onOpenTrack} onShowAll={() => setShowAll(true)}
      onPublish={() => write(client.certificates.publish({ id: cert.id }))} onUnpublish={() => write(client.certificates.unpublish({ id: cert.id }))} />
  );
}
