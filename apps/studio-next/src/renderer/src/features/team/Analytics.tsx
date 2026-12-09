import { ChartColumn } from "lucide-react";
import { useEffect, useState } from "react";
import type { OrgUsage } from "@matrix-os/contracts/team-org";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { Button, EmptyState, ErrorBanner, Select, cx } from "@matrix-os/studio-ui";
import { teamErrorCopy } from "./api";
import { FIGMA_ANALYTICS } from "./fixtures";
import { analyticsTiles, formatUsd, type AnalyticsTile } from "./model";
import { useTeam } from "./store";
import { teamApi } from "./store";

/** 33.1 Org analytics (3138:85252): stat tiles, adoption by team, top people. Admins only. */
export function OrgAnalytics(_: SurfaceProps) {
  return fixtureActive("figma") ? <FixtureAnalytics /> : <LiveAnalytics />;
}

function Header({ title, month, children }: { title: string; month: string; children?: React.ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-default pr-3 pl-5">
      <h1 className="type-body-medium m-0 text-text-primary">{title}</h1>
      <span className="type-small text-text-muted">{month}</span>
      <span className="flex-1" />
      {children}
    </header>
  );
}

function Tiles({ tiles }: { tiles: readonly AnalyticsTile[] }) {
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}>
      {tiles.map((tile) => (
        <div key={tile.label} className="flex flex-col gap-1 rounded-lg border border-border-default px-4 py-3.5">
          <span className="type-small text-text-muted">{tile.label}</span>
          <span className="type-metric text-text-primary">{tile.value}</span>
          <span className={cx("type-small", tile.subTone === "done" ? "text-tint-text-done" : "text-text-muted")}>{tile.sub}</span>
        </div>
      ))}
    </div>
  );
}

function Table({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border border-border-default">
      <h2 className="type-overline m-0 flex h-[30px] items-center border-b border-border-default bg-surface-sunken px-4 text-text-muted">{title}</h2>
      <div className="flex flex-col divide-y divide-border-default">{children}</div>
    </section>
  );
}

function FixtureAnalytics() {
  const [scope, setScope] = useState("all");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header title={FIGMA_ANALYTICS.title} month={FIGMA_ANALYTICS.month}>
        <Select label="Teams" value={scope} onChange={setScope} options={[{ value: "all", label: "All teams" }, { value: "eng", label: "Engineering" }, { value: "ops", label: "Operations" }]} />
      </Header>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-5">
        <Tiles tiles={FIGMA_ANALYTICS.tiles} />
        <Table title="Adoption by team">
          {FIGMA_ANALYTICS.adoption.map((row) => (
            <div key={row.team} className="flex h-[35px] items-center gap-4 px-4">
              <span className="type-body-medium w-[156px] shrink-0 text-text-primary">{row.team}</span>
              <span aria-hidden className="h-2 w-[260px] shrink-0 overflow-hidden rounded-full bg-surface-hover">
                <span className="block h-full rounded-full bg-status-working" style={{ width: `${row.pct}%` }} />
              </span>
              <span className="type-small text-text-muted">{row.pct}% weekly active</span>
              <span className="flex-1" />
              <span className="type-small text-text-muted">{row.saved}</span>
            </div>
          ))}
        </Table>
        <Table title="Top people · tasks delegated">
          {FIGMA_ANALYTICS.people.map((row) => (
            <div key={row.name} className="flex h-[35px] items-center gap-4 px-4">
              <span className="type-body-medium flex-1 text-text-primary">{row.name}</span>
              <span className="type-small text-text-muted">{row.tasks}</span>
              <span className="type-small text-text-muted">{row.spend}</span>
            </div>
          ))}
        </Table>
      </div>
    </div>
  );
}

function LiveAnalytics() {
  const { view } = useTeam();
  const [usage, setUsage] = useState<OrgUsage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const org = view.org;
  useEffect(() => {
    if (!org) return;
    let cancelled = false;
    setProblem(null);
    teamApi().usage(org.id)
      .then((result) => { if (!cancelled) setUsage(result); })
      .catch((error: unknown) => { if (!cancelled) setProblem(teamErrorCopy(error)); });
    return () => { cancelled = true; };
  }, [org, attempt]);

  if (!org) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Header title="Org analytics" month="" />
        <div className="flex flex-1 items-center justify-center">
          <EmptyState icon={ChartColumn} title="Analytics come with a team" description="See adoption, spend and time saved once people join." />
        </div>
      </div>
    );
  }
  const month = usage ? new Date(`${usage.month}-01T00:00:00`).toLocaleDateString("en-US", { month: "long" }) : "";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header title={`Org analytics · ${org.name}`} month={month} />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-5">
        {problem ? <ErrorBanner message={problem} action={<Button size="sm" variant="ghost" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>} /> : null}
        {usage ? (
          <>
            <Tiles tiles={analyticsTiles(usage)} />
            <Table title="Top people · AI spend">
              {usage.people.slice(0, 10).map((person) => (
                <div key={person.actorId} className="flex h-[35px] items-center gap-4 px-4">
                  <span className="type-body-medium flex-1 text-text-primary">{person.name ?? "Member"}</span>
                  <span className="type-small text-text-muted">{person.requests.toLocaleString("en-US")} requests</span>
                  <span className="type-small text-text-muted">{formatUsd(person.spendCents)} AI</span>
                </div>
              ))}
              {usage.people.length === 0 ? <div className="type-small px-4 py-2.5 text-text-faint">No AI use yet this month.</div> : null}
            </Table>
          </>
        ) : null}
      </div>
    </div>
  );
}
