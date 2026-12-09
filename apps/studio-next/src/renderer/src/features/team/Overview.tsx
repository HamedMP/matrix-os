import { ExternalLink, Link2, Plus, Sparkles, Users } from "lucide-react";
import { useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { avatarColorFor, BrandLogo, Button, EmptyState, ErrorBanner, MachineChip, MemberTile, PageTabs, StatusGlyph, BRAND_LOGOS } from "@matrix-os/studio-ui";
import { hireEmployee, messageMember, openBoard, openEmployee, teleport } from "./actions";
import { InviteDialog, useCopyInviteLink } from "./InviteDialog";
import { teamSubtitle, type TeamEmployee, type TeamPerson, type TeamView } from "./model";
import { Card, PageHeader, TagChip } from "./parts";
import { useTeam } from "./store";

type RosterTab = "everyone" | "people" | "ai" | "tickets";

/** Team home: 15.1 people and AI employees, or L6.2 "Team · just you" when nobody else is here. */
export function TeamOverview() {
  const { view, status, problem, reload } = useTeam();
  const [inviteOpen, setInviteOpen] = useState(false);
  const copyLink = useCopyInviteLink(view.org, () => setInviteOpen(true));
  const alone = view.people.length === 0 && view.employees.length === 0;

  if (status === "loading") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title="Team" />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {alone ? (
        <>
          <PageHeader title="Team" subtitle={view.org?.name ?? "Just you"} />
          {problem ? <ErrorBanner className="mx-5 mt-4" message={problem} action={<Button size="sm" variant="ghost" onClick={() => void reload()}>Retry</Button>} /> : null}
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
            <EmptyState
              icon={Users}
              title="Invite your team"
              description="Share boards, rabbits, and computers with your team."
              actions={(
                <>
                  <Button variant="primary" icon={Plus} onClick={() => setInviteOpen(true)}>Invite people</Button>
                  <Button variant="outline" icon={Link2} loading={copyLink.busy} onClick={() => void copyLink.run()}>Copy invite link</Button>
                </>
              )}
            />
          </div>
        </>
      ) : (
        <Roster view={view} problem={problem} onReload={() => void reload()} onInvite={() => setInviteOpen(true)} />
      )}
      <InviteDialog open={inviteOpen} org={view.org} onClose={() => setInviteOpen(false)} />
    </div>
  );
}

function Roster({ view, problem, onReload, onInvite }: { view: TeamView; problem: string | null; onReload(): void; onInvite(): void }) {
  const client = useClient();
  const [tab, setTab] = useState<RosterTab>("everyone");
  const ctx = () => shellContext(client);
  const choose = (next: RosterTab) => {
    if (next === "tickets") openBoard(ctx());
    else setTab(next);
  };
  const showPeople = tab !== "ai";
  const showEmployees = tab !== "people";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Team" subtitle={teamSubtitle(view)}>
        <Button variant="outline" icon={Plus} onClick={onInvite}>Invite person</Button>
        <Button variant="primary" icon={Sparkles} onClick={() => hireEmployee(ctx())}>Hire AI employee</Button>
      </PageHeader>
      <div className="flex shrink-0 items-end gap-4 border-b border-border-default px-5">
        <PageTabs<RosterTab>
          label="Team"
          value={tab}
          onChange={choose}
          tabs={[{ value: "everyone", label: "Everyone" }, { value: "people", label: "People" }, { value: "ai", label: "AI employees" }, { value: "tickets", label: "Tickets" }]}
        />
        <span className="min-w-0 flex-1" />
        <TicketSources view={view} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {problem ? <ErrorBanner className="mx-6 mt-4" message={problem} action={<Button size="sm" variant="ghost" onClick={onReload}>Retry</Button>} /> : null}
        <div className={`grid gap-6 p-6 ${showPeople && showEmployees ? "grid-cols-2" : "grid-cols-1"}`}>
          {showPeople ? (
            <section aria-label="People" className="flex min-w-0 flex-col gap-2.5">
              <h2 className="type-body-medium m-0 text-text-primary">People</h2>
              {view.people.length ? (
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {view.people.map((person) => <PersonCard key={person.id} person={person} onMessage={() => messageMember(ctx(), person.name)} />)}
                </ul>
              ) : (
                <Card className="flex items-center gap-3 p-3">
                  <span className="type-small min-w-0 flex-1 text-text-muted">Just you so far.</span>
                  <Button size="sm" variant="outline" icon={Plus} onClick={onInvite}>Invite</Button>
                </Card>
              )}
            </section>
          ) : null}
          {showEmployees ? (
            <section aria-label="AI employees" className="flex min-w-0 flex-col gap-2.5">
              <h2 className="type-body-medium m-0 text-text-primary">AI employees</h2>
              {view.employees.length ? (
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {view.employees.map((employee) => (
                    <EmployeeCard key={employee.id} employee={employee} onOpen={() => openEmployee(ctx(), employee)} onTeleport={() => teleport(ctx(), employee.name)} />
                  ))}
                </ul>
              ) : (
                <Card className="flex items-center gap-3 p-3">
                  <span className="type-small min-w-0 flex-1 text-text-muted">No AI employees yet.</span>
                  <Button size="sm" variant="outline" icon={Sparkles} onClick={() => hireEmployee(ctx())}>Hire</Button>
                </Card>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function TicketSources({ view }: { view: TeamView }) {
  if (!view.ticketSources.length) return null;
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 pb-2">
      <span className="type-small text-text-muted">Tickets from</span>
      {view.ticketSources.map((brand) => (
        <span key={brand} className="flex items-center gap-2">
          <BrandLogo brand={brand} />
          <span className="type-small text-text-primary">{BRAND_LOGOS[brand].label}</span>
        </span>
      ))}
      {view.openTickets !== null ? (
        <span className="type-small text-text-faint">· {view.openTickets} open{view.ticketsOnEmployees ? `, ${view.ticketsOnEmployees} on AI employees` : ""}</span>
      ) : null}
    </div>
  );
}

function PersonCard({ person, onMessage }: { person: TeamPerson; onMessage(): void }) {
  return (
    <li className="flex items-start gap-3 rounded-lg border border-border-default bg-surface-base p-3">
      <MemberTile name={person.name} kind="person" color={person.color ?? avatarColorFor(person.id)} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <span className="type-body-medium truncate text-text-primary">{person.name}</span>
          <span className="type-small shrink-0 text-text-faint">{person.title}</span>
        </div>
        {person.tags.length ? <div className="flex gap-1">{person.tags.map((tag) => <TagChip key={tag}>{tag}</TagChip>)}</div> : null}
        {person.line ? <span className="type-small truncate text-text-muted">{person.line}</span> : person.email ? <span className="type-small truncate text-text-muted">{person.email}</span> : null}
      </div>
      <Button size="sm" variant="ghost" onClick={onMessage}>Message</Button>
    </li>
  );
}

function EmployeeCard({ employee, onOpen, onTeleport }: { employee: TeamEmployee; onOpen(): void; onTeleport(): void }) {
  return (
    <li className="relative flex items-start gap-3 rounded-lg border border-border-default bg-surface-base p-3 hover:bg-surface-hover">
      <MemberTile name={employee.name} kind="ai" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-1.5">
          {/* The name opens the profile; the whole card is its hit area. */}
          <button type="button" onClick={onOpen} className="type-body-medium truncate rounded-sm text-text-primary after:absolute after:inset-0 after:content-['']">
            {employee.name}
          </button>
          <span className="type-small shrink-0 text-text-faint">{employee.title}</span>
          <StatusGlyph status={employee.status} />
        </div>
        <div className="flex items-center gap-1.5">
          {employee.computer ? <MachineChip name={employee.computer.name} state={employee.computer.state} /> : null}
          {employee.integrations.map((brand) => <BrandLogo key={brand} brand={brand} />)}
        </div>
        <span className="type-small truncate text-text-muted">{employee.line}</span>
      </div>
      <Button size="sm" variant="outline" icon={ExternalLink} className="relative z-10" onClick={onTeleport}>Teleport</Button>
    </li>
  );
}
