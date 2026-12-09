import { useState } from "react";
import { GraduationCap } from "lucide-react";
import type { AcademyClient, AcademyOrgClient } from "@matrix-os/client";
import type { ExerciseRun } from "@matrix-os/contracts/academy";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { AcademyAside, AcademyHome } from "./AcademyHome.js";
import { CertificatesView, LessonRunPanel, SkillProfileView, TeamView, TrackDetailView } from "./AcademyViews.js";

const ACADEMY_TABS = [
  { id: "home", label: "Home" }, { id: "profile", label: "Skill profile" }, { id: "tracks", label: "Tracks" },
  { id: "certificates", label: "Certificates" }, { id: "team", label: "Team" },
] as const;
export type AcademyTab = (typeof ACADEMY_TABS)[number]["id"];

export interface AcademyAppProps {
  client: AcademyClient;
  /** Academy for teams; the Team tab is hidden without it. */
  orgClient?: AcademyOrgClient | null;
  orgId?: string | null;
  computerId: string;
  initialTab?: AcademyTab;
}

function HomeTab({ client, onOpenTrack, onStart, onOpenProfile }: { client: AcademyClient; onOpenTrack: (id: string) => void; onStart: (trackId: string, lessonId: string) => void; onOpenProfile: () => void }) {
  const home = useSectionResource((signal) => client.home({ signal }), "academy-home");
  if (!home.data) return home.status === "error" ? <SectionError title="Academy unavailable" onRetry={home.reload} /> : <SectionLoading slow={home.slow} label="Loading Academy" />;
  return (
    <div className="sx-page" style={{ height: "auto" }}>
      <div className="sx-body" style={{ flex: 1, minWidth: 0 }}>
        {home.data.refreshFailed || home.status === "error" ? <SectionStaleBanner text="Couldn't refresh" onRetry={home.reload} /> : null}
        <AcademyHome home={home.data} onOpenTrack={onOpenTrack} onStartLesson={onStart} />
      </div>
      {home.data.hasData ? <aside className="sx-aside"><AcademyAside home={home.data} onOpenProfile={onOpenProfile} /></aside> : null}
    </div>
  );
}

/** Matrix Academy (Figma section 86): Home · Skill profile · Tracks · Certificates · Team. */
export function AcademyApp({ client, orgClient = null, orgId = null, computerId, initialTab = "home" }: AcademyAppProps) {
  const [tab, setTab] = useState<AcademyTab>(initialTab);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [run, setRun] = useState<ExerciseRun | null>(null);
  const tabs = ACADEMY_TABS.filter((entry) => entry.id !== "team" || (orgClient && orgId));

  const start = (lessonId: string) => {
    client.lessons.start({ lessonId, computerId, project: null }).then(setRun, (cause: unknown) => {
      console.warn("[academy] start failed", cause instanceof Error ? cause.name : "UnknownError");
    });
  };
  const openTrack = (id: string) => { setTrackId(id); setTab("tracks"); };

  let body;
  if (tab === "profile") body = <SkillProfileView client={client} />;
  else if (tab === "certificates") body = <CertificatesView client={client} />;
  else if (tab === "team" && orgClient && orgId) body = <TeamView client={orgClient} orgId={orgId} />;
  else if (tab === "tracks" && trackId) body = <TrackDetailView client={client} trackId={trackId} onBack={() => setTrackId(null)} onStart={start} />;
  else body = <HomeTab client={client} onOpenTrack={openTrack} onStart={(track, lesson) => { setTrackId(track); start(lesson); }} onOpenProfile={() => setTab("profile")} />;

  return (
    <SectionPage icon={GraduationCap} title="Academy" subtitle="From your AI usage" info="Lessons run on your own projects in a throwaway worktree." testId="academy"
      tabs={<PageTabs label="Academy" items={tabs} value={tab} onChange={(id) => setTab(id as AcademyTab)} />}>
      {run ? <LessonRunPanel client={client} run={run} onDone={() => setRun(null)} /> : null}
      {body}
    </SectionPage>
  );
}
