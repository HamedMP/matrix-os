import { useState } from "react";
import { Download, Pencil, Plus, Send, ShieldCheck } from "lucide-react";
import { isMatrixClientError, type AcademyClient, type AcademyOrgClient } from "@matrix-os/client";
import type { AcademyPeriod, TeamOverview } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { AssignDialog } from "./AssignDialog.js";
import type { AcademyPage } from "./parts.js";
import { TeamAssignedBody, TeamPlanBody } from "./TeamAssigned.js";
import { teamOverviewCsv } from "./team-model.js";
import { TeamNotEnabled, TeamOverviewBody } from "./TeamOverview.js";

const SUB_TABS = [{ id: "overview", label: "Overview" }, { id: "assigned", label: "Assigned" }, { id: "workshops", label: "Workshops" }, { id: "plans", label: "Plans" }] as const;
type SubTab = (typeof SUB_TABS)[number]["id"];
const PERIOD_LABEL: Record<AcademyPeriod, string> = { week: "Last 7 days", month: "Last 30 days", quarter: "Last 90 days" };

/** The platform refused this person for this organization (not an admin, or no longer a member). */
const NO_ACCESS = { status: "no_access" } as const;

function overviewOrNoAccess(load: Promise<TeamOverview>): Promise<TeamOverview | typeof NO_ACCESS> {
  return load.catch((error: unknown) => {
    if (isMatrixClientError(error) && (error.code === "denied" || error.code === "not_found")) return NO_ACCESS;
    throw error;
  });
}

function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export interface TeamTabProps {
  client: AcademyClient;
  orgClient: AcademyOrgClient;
  orgId: string;
  Page: AcademyPage;
  /** Team › Workshops opens the Workshops tab when workshops are on. */
  onOpenWorkshops?: () => void;
}

/** Academy › Team (Figma 86.9–86.12, 86.15). */
export function TeamTab({ client, orgClient, orgId, Page, onOpenWorkshops }: TeamTabProps) {
  const [sub, setSub] = useState<SubTab>("overview");
  const [period, setPeriod] = useState<AcademyPeriod>("month");
  const [assign, setAssign] = useState<{ trackId?: string; targetKey?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const overview = useSectionResource((signal) => overviewOrNoAccess(orgClient.overview({ orgId, period }, { signal })), `academy-team:${orgId}:${period}`);
  const assignments = useSectionResource((signal) => orgClient.assignments.list({ orgId }, { signal }), `academy-assigned:${orgId}`);
  const plan = useSectionResource((signal) => orgClient.plans.get({ orgId }, { signal }), `academy-plan:${orgId}`);
  const tracks = useSectionResource((signal) => client.tracks.list({ signal }), "academy-team-tracks");

  if (!overview.data) {
    return <Page>{overview.status === "error" ? <SectionError title="Team view unavailable" onRetry={overview.reload} /> : <SectionLoading slow={overview.slow} label="Loading team" />}</Page>;
  }
  const data = overview.data;
  if (data.status === "no_access") return <Page><EmptyState icon={ShieldCheck} title="Team access required" description="An organization admin can access this view." /></Page>;
  if (data.status === "not_enabled") return <Page subtitle={data.orgName}><TeamNotEnabled /></Page>;
  const subtitle = `${data.orgName} · ${data.memberCount} people`;

  const tabs = SUB_TABS.filter((tab) => tab.id !== "workshops" || onOpenWorkshops);
  const assignButton = <Button tone="studio" size="sm" onClick={() => setAssign({})}><Plus aria-hidden />Assign</Button>;
  const exportButton = <Button tone="studio" variant="secondary" size="sm" onClick={() => downloadCsv(`academy-${data.orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`, teamOverviewCsv(data))}><Download aria-hidden />Export</Button>;

  let body;
  let title: string | undefined;
  let pageSubtitle = subtitle;
  let actions = (
    <>
      {data.tiles.adoption || data.tiles.weeklyActive ? <Select value={period} onValueChange={(value) => setPeriod(value as AcademyPeriod)}>
        <SelectTrigger tone="studio" aria-label="Period"><SelectValue /></SelectTrigger>
        <SelectContent>{(Object.keys(PERIOD_LABEL) as AcademyPeriod[]).map((key) => <SelectItem key={key} value={key}>{PERIOD_LABEL[key]}</SelectItem>)}</SelectContent>
      </Select> : null}
      {exportButton}{assignButton}
    </>
  );
  if (sub === "assigned") {
    actions = <>{exportButton}{assignButton}</>;
    body = assignments.data
      ? <TeamAssignedBody assignments={assignments.data} client={orgClient} orgId={orgId} />
      : assignments.status === "error" ? <SectionError title="Assignments unavailable" onRetry={assignments.reload} /> : <SectionLoading slow={assignments.slow} label="Loading assignments" />;
  } else if (sub === "plans") {
    if (plan.data) {
      title = plan.data.name;
      pageSubtitle = `${plan.data.weeks} weeks · ${plan.data.people} people`;
    }
    actions = (
      <>
        <Button tone="studio" variant="secondary" size="sm" disabled title="Plans are set up with the Matrix team"><Pencil aria-hidden />Edit plan</Button>
        <Button tone="studio" size="sm" disabled title="Reports send on the plan's schedule"><Send aria-hidden />Send report</Button>
      </>
    );
    body = plan.status === "error" && plan.data === null ? <SectionError title="Plan unavailable" onRetry={plan.reload} />
      : plan.status === "loading" && plan.data === null ? <SectionLoading slow={plan.slow} label="Loading plan" /> : <TeamPlanBody plan={plan.data} />;
  } else {
    body = <TeamOverviewBody overview={data} onAssign={setAssign} />;
  }

  return (
    <Page title={title} subtitle={pageSubtitle} actions={actions}>
      <PageTabs label="Team" items={tabs} value={sub} onChange={(id) => (id === "workshops" ? onOpenWorkshops?.() : setSub(id as SubTab))} />
      {notice ? <p role="status" className="sx-meta" style={{ margin: 0 }}>{notice}</p> : null}
      {body}
      {assign ? (
        <AssignDialog open onClose={() => setAssign(null)} client={orgClient} orgId={orgId} overview={data} tracks={tracks.data ?? []} preset={assign}
          onAssigned={(people) => { setAssign(null); setNotice(`Assigned to ${people} people.`); assignments.reload(); overview.reload(); }} />
      ) : null}
    </Page>
  );
}
