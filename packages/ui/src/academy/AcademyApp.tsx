import { useState } from "react";
import { ArrowLeft, History, RefreshCcw } from "lucide-react";
import type { AcademyClient, AcademyOrgClient, AcademyWorkshopClient } from "@matrix-os/client";
import type { ExerciseRun, InsightPick } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { AcademyFrame, AcademyFrameTabs } from "./AcademyFrame.js";
import { AcademyAside, AcademyHome } from "./AcademyHome.js";
import { CertificatesView } from "./CertificatesView.js";
import { FirstRunView } from "./FirstRun.js";
import { LessonRunPanel } from "./LessonRun.js";
import { SkillProfileBody } from "./SkillProfileView.js";
import { TeamTab } from "./TeamTab.js";
import { TrackDetailView, TracksListView } from "./TrackViews.js";
import { WorkshopConsoleBody } from "./WorkshopConsole.js";

const ACADEMY_TABS = [
  { id: "home", label: "Home" }, { id: "profile", label: "Skill profile" }, { id: "tracks", label: "Tracks" },
  { id: "certificates", label: "Certificates" }, { id: "team", label: "Team" }, { id: "workshops", label: "Workshops" },
] as const;
export type AcademyTab = (typeof ACADEMY_TABS)[number]["id"];

export interface AcademyAppProps {
  client: AcademyClient;
  /** Academy for teams; the Team tab is hidden without it. */
  orgClient?: AcademyOrgClient | null;
  orgId?: string | null;
  /** Account and organization; a change remounts the team view so a late answer for the old scope never shows. */
  orgScope?: string | null;
  /** Live workshops (`studio_v2_academy_workshops`); the Workshops tab is hidden without it. */
  workshopClient?: AcademyWorkshopClient | null;
  computerId: string;
  initialTab?: AcademyTab;
  onOpenSettings?: () => void;
  onAskTutor?: () => void;
  /** Clock for countdowns and "2h ago"; tests pin it. */
  now?: () => Date;
}

function HomeTab({ client, onOpenTrack, onStart, onOpenProfile, onBrowse, onUpload, onOpenSettings, onAskTutor }: {
  client: AcademyClient; onOpenTrack: (id: string) => void; onStart: (trackId: string, lessonId: string) => void; onOpenProfile: () => void;
  onBrowse: () => void; onUpload: () => void; onOpenSettings?: () => void; onAskTutor?: () => void;
}) {
  const home = useSectionResource((signal) => client.home({ signal }), "academy-home");
  if (!home.data) {
    return <AcademyFrame>{home.status === "error" ? <SectionError title="Academy unavailable" onRetry={home.reload} /> : <SectionLoading slow={home.slow} label="Loading Academy" />}</AcademyFrame>;
  }
  const data = home.data;
  const dismiss = (pick: InsightPick) => {
    client.picks.dismiss({ id: pick.id }).then(home.reload, (cause: unknown) => {
      console.warn("[academy] dismiss failed", cause instanceof Error ? cause.name : "UnknownError");
    });
  };
  const actions = (
    <>
      {data.hasData ? <Button tone="studio" variant="secondary" size="sm" onClick={onOpenProfile}><History aria-hidden />{data.sessionCount.toLocaleString("en-US")} sessions</Button> : null}
      <Button tone="studio" size="sm" onClick={onBrowse}>Browse tracks</Button>
    </>
  );
  return (
    <AcademyFrame actions={actions} aside={data.hasData ? <AcademyAside home={data} onOpenProfile={onOpenProfile} onAskTutor={onAskTutor} onOpenSettings={onOpenSettings} /> : undefined}>
      {data.refreshFailed || home.status === "error" ? <SectionStaleBanner text="Couldn't refresh" onRetry={home.reload} /> : null}
      <AcademyHome home={data} onOpenTrack={onOpenTrack} onStartLesson={onStart} onBrowseTracks={onBrowse} onDismissPick={dismiss} onUploadHistory={onUpload} />
    </AcademyFrame>
  );
}

function ProfileTab({ client, onManageHistory, onStartLesson, now }: { client: AcademyClient; onManageHistory: () => void; onStartLesson: (lessonId: string) => void; now: () => Date }) {
  const profile = useSectionResource((signal) => client.profile({ signal }), "academy-profile");
  const actions = (
    <>
      <Button tone="studio" variant="secondary" size="sm" onClick={onManageHistory}><History aria-hidden />Manage history</Button>
      <Button tone="studio" variant="secondary" size="sm" onClick={profile.reload}><RefreshCcw aria-hidden />Re-run</Button>
    </>
  );
  let body;
  if (profile.data) body = <SkillProfileBody profile={profile.data} now={now()} onAddLessons={(ids) => ids[0] && onStartLesson(ids[0])} />;
  else body = profile.status === "error" ? <SectionError title="Profile unavailable" onRetry={profile.reload} /> : <SectionLoading slow={profile.slow} label="Loading profile" />;
  return <AcademyFrame actions={actions}>{body}</AcademyFrame>;
}

function WorkshopsTab({ client, now }: { client: AcademyWorkshopClient; now: () => Date }) {
  const live = useSectionResource((signal) => client.console({ workshopId: "current" }, { signal }), "academy-workshop");
  const [override, setOverride] = useState<typeof live.data>(null);
  const data = override ?? live.data;
  if (!data) {
    return <AcademyFrame>{live.status === "error" ? <SectionError title="Workshop unavailable" onRetry={live.reload} /> : <SectionLoading slow={live.slow} label="Loading workshop" />}</AcademyFrame>;
  }
  return <WorkshopConsoleBody data={data} client={client} onChange={setOverride} Page={AcademyFrame} now={now()} />;
}

/** Matrix Academy (Figma section 86): Home · Skill profile · Tracks · Certificates · Team · Workshops. */
export function AcademyApp({ client, orgClient = null, orgId = null, orgScope = null, workshopClient = null, computerId, initialTab = "home", onOpenSettings, onAskTutor, now = () => new Date() }: AcademyAppProps) {
  const [selectedTab, setTab] = useState<AcademyTab>(initialTab);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [run, setRun] = useState<ExerciseRun | null>(null);
  const [firstRun, setFirstRun] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const teams = Boolean(orgClient && orgId);
  const tabs = ACADEMY_TABS.filter((entry) => (entry.id !== "team" || teams) && (entry.id !== "workshops" || workshopClient));
  // A tab that disappears (organization lost, flag off) falls back to Home.
  const tab: AcademyTab = tabs.some((entry) => entry.id === selectedTab) ? selectedTab : "home";

  const start = (lessonId: string, project: string | null = null) => {
    setStartError(null);
    client.lessons.start({ lessonId, computerId, project }).then((next) => { setFirstRun(false); setRun(next); }, (cause: unknown) => {
      console.warn("[academy] start failed", cause instanceof Error ? cause.name : "UnknownError");
      setStartError("Couldn't start the lesson. Check that your computer is online.");
    });
  };
  const openTrack = (id: string) => { setRun(null); setTrackId(id); setTab("tracks"); };
  const go = (next: AcademyTab) => { setRun(null); setFirstRun(false); if (next === "tracks") setTrackId(null); setTab(next); };

  let body;
  if (firstRun) {
    body = (
      <AcademyFrame hideTabs actions={<Button tone="studio" variant="ghost" size="sm" onClick={() => setFirstRun(false)}><ArrowLeft aria-hidden />Back</Button>}>
        <FirstRunView client={client} onTakePlacement={() => setFirstRun(false)} />
      </AcademyFrame>
    );
  } else if (run) {
    body = <AcademyFrame><LessonRunPanel key={run.id} client={client} run={run} workshopClient={workshopClient} now={now} onDone={() => setRun(null)} /></AcademyFrame>;
  } else if (tab === "profile") {
    body = <ProfileTab client={client} now={now} onManageHistory={() => setFirstRun(true)} onStartLesson={(lessonId) => start(lessonId)} />;
  } else if (tab === "certificates") {
    body = <AcademyFrame><CertificatesView client={client} onOpenTrack={openTrack} /></AcademyFrame>;
  } else if (tab === "team" && orgClient && orgId) {
    body = <TeamTab key={orgScope ?? orgId} client={client} orgClient={orgClient} orgId={orgId} Page={AcademyFrame} onOpenWorkshops={workshopClient ? () => go("workshops") : undefined} />;
  } else if (tab === "workshops" && workshopClient) {
    body = <WorkshopsTab client={workshopClient} now={now} />;
  } else if (tab === "tracks") {
    body = trackId
      ? <AcademyFrame><TrackDetailView client={client} trackId={trackId} onBack={() => setTrackId(null)} onStart={start} /></AcademyFrame>
      : <AcademyFrame><TracksListView client={client} onOpenTrack={openTrack} /></AcademyFrame>;
  } else {
    body = (
      <HomeTab client={client} onOpenTrack={openTrack} onStart={(_track, lesson) => start(lesson)} onOpenProfile={() => go("profile")}
        onBrowse={() => go("tracks")} onUpload={() => setFirstRun(true)} onOpenSettings={onOpenSettings} onAskTutor={onAskTutor} />
    );
  }

  return (
    <AcademyFrameTabs tabs={<PageTabs label="Academy" items={tabs} value={tab} onChange={(id) => go(id as AcademyTab)} />}>
      {startError ? <div className="sx-banner" role="alert" style={{ borderRadius: 0 }}><span className="ac-grow">{startError}</span><Button tone="studio" variant="ghost" size="sm" onClick={() => setStartError(null)}>Dismiss</Button></div> : null}
      {body}
    </AcademyFrameTabs>
  );
}
