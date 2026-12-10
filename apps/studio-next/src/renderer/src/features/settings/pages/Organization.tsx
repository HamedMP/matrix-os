import type { TeamMember } from "@matrix-os/contracts/team-org";
import { Building2, MoreHorizontal, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Avatar, Button, COMPUTER_COLORS, ConfirmDialog, Dialog, EmptyState, Field, Icon, IconButton, Input, Menu, MenuItem, Select, SettingsRow, Switch,
  type ComputerColor,
} from "@matrix-os/studio-ui";
import { currentBearer } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { createTeamApi, TeamApiError, teamErrorCopy } from "@/features/team/api";
import { InviteDialog } from "@/features/team/InviteDialog";
import { removeMember, renameOrganization, restErrorCopy, setMemberRole, type OrgRole } from "../data/rest-api";
import { openExternal, WEB_ACCOUNT_URL } from "../data/rest-links";
import { Card, Section, SkeletonRows } from "../parts";
import { CardNote, HeaderCard } from "./rest-parts";

interface OrgView { id: string; name: string; memberCount: number; viewerRole: OrgRole; members: TeamMember[] }

/** DESIGN FIXTURE (`?fixture=figma`, Figma 3g.17 `3050:15940`). */
const FIGMA_ORG: OrgView = {
  id: "fixture", name: "Acme Studio", memberCount: 3, viewerRole: "org:admin",
  members: [
    { actorId: "user_fx1", displayName: "Yuhan", emailAddress: "yuhan@example.com", role: "org:admin" },
    { actorId: "user_fx2", displayName: "Nima", emailAddress: "nima@example.com", role: "org:admin" },
    { actorId: "user_fx3", displayName: "Amin", emailAddress: "amin@example.com", role: "org:member" },
  ],
};
const MEMBER_COLORS: ComputerColor[] = ["violet", "cyan", "brown", "lime", "pink", "fuchsia", "yellow", "slate"];
const ROLE_OPTIONS = [{ value: "org:admin", label: "Admin" }, { value: "org:member", label: "Member" }] as const;

let teamApi: ReturnType<typeof createTeamApi> | null = null;
const api = () => (teamApi ??= createTeamApi({ fetch: (...args) => globalThis.fetch(...args), bearer: currentBearer }));

/** Members take the Figma colours in roster order (violet, teal, orange, ...). */
function colorAt(index: number): ComputerColor {
  return MEMBER_COLORS[index % MEMBER_COLORS.length] ?? COMPUTER_COLORS[0];
}

/**
 * 3g.17 Settings · Organization (`3050:15940`): the team's name, its members and their roles.
 * Live from the platform (`/api/organizations`, `/team`); admins rename, change roles and remove
 * members. The Sharing switches have no route yet (studio-next-gaps.md, settings-rest).
 */
export function OrganizationPage() {
  const fixture = fixtureActive("figma");
  const [org, setOrg] = useState<OrgView | null>(fixture ? FIGMA_ORG : null);
  const [state, setState] = useState<"loading" | "ready" | "none" | "error">(fixture ? "ready" : "loading");
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await api().organizations();
      const first = list.organizations[0];
      if (!first) { setOrg(null); setState("none"); return; }
      const roster = await api().roster(first.organizationId);
      setOrg({ id: first.organizationId, name: roster.organization.name, memberCount: roster.organization.memberCount, viewerRole: roster.viewerRole, members: roster.members });
      setState("ready");
    } catch (failure: unknown) {
      // A Studio device sign-in isn't accepted by the platform's organization routes yet (studio-next-gaps.md).
      setError(failure instanceof TeamApiError && failure.code === "signed_out" ? "Organizations open on the web for now. Manage your team at app.matrix-os.com." : teamErrorCopy(failure));
      setState("error");
    }
  }, []);

  useEffect(() => {
    if (!fixture) void load();
  }, [fixture, load]);

  const admin = org?.viewerRole === "org:admin";
  const act = async (run: () => Promise<void>, title: string) => {
    if (fixture) return;
    try {
      await run();
      await load();
    } catch (failure: unknown) {
      notify({ tone: "error", title, body: restErrorCopy(failure, "your organization") });
    }
  };

  if (state === "loading") return <Card><SkeletonRows count={3} height={57} /></Card>;
  if (state === "error") {
    return (
      <HeaderCard
        label="Organization"
        mark={<OrgTile />}
        title="Organization"
        line={error}
        actions={<Button size="sm" variant="outline" onClick={() => openExternal(WEB_ACCOUNT_URL)}>Open on the web</Button>}
      />
    );
  }
  if (state === "none" || !org) {
    return (
      <EmptyState
        icon={Building2}
        title="No organization yet"
        description="Make one to share rabbits, apps and computers with your team."
        actions={<Button variant="outline" onClick={() => openExternal(WEB_ACCOUNT_URL)}>Create on the web</Button>}
        className="mt-16 self-center"
      />
    );
  }

  return (
    <>
      <HeaderCard
        label="Organization"
        mark={<OrgTile />}
        title={org.name}
        line={`${org.memberCount} ${org.memberCount === 1 ? "member" : "members"} · shared rabbits and apps`}
        actions={admin ? <Button size="sm" variant="outline" onClick={() => setRenaming(true)}>Rename</Button> : null}
      />
      <Section
        title="Members"
        className="mt-7"
        action={admin ? <Button size="sm" variant="primary" icon={Plus} onClick={() => { if (!fixture) setInviting(true); }}>Invite</Button> : null}
      >
        <Card label="Members">
          {org.members.length === 0 ? <CardNote>No members listed yet.</CardNote> : null}
          {org.members.map((member, index) => (
            <MemberRow
              key={member.actorId}
              member={member}
              color={colorAt(index)}
              admin={admin}
              onRole={(role) => void act(() => setMemberRole(org.id, member.actorId, role), "Couldn't change the role")}
              onRemove={() => void act(() => removeMember(org.id, member.actorId), "Couldn't remove the member")}
            />
          ))}
        </Card>
      </Section>
      {fixture ? (
        <Section title="Sharing" className="mt-7">
          <Card label="Sharing">
            <SettingsRow title="Members can see shared rabbits" control={<Switch label="Members can see shared rabbits" checked onChange={() => undefined} />} />
            <SettingsRow title="Members can start agents on shared computers" description="Each run is logged with who started it." control={<Switch label="Members can start agents on shared computers" checked={false} onChange={() => undefined} />} />
          </Card>
        </Section>
      ) : null}
      {renaming ? <RenameDialog open current={org.name} onClose={() => setRenaming(false)} onSave={(name) => act(() => renameOrganization(org.id, name), "Couldn't rename")} /> : null}
      {inviting ? <InviteDialog open org={{ id: org.id, name: org.name, role: org.viewerRole }} onClose={() => { setInviting(false); void load(); }} /> : null}
    </>
  );
}

function OrgTile() {
  return <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-border-default bg-surface-sunken text-text-primary"><Icon icon={Building2} size={18} /></span>;
}

function MemberRow({ member, color, admin, onRole, onRemove }: { member: TeamMember; color: ComputerColor; admin: boolean; onRole(role: OrgRole): void; onRemove(): void }) {
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="flex min-h-[57px] items-center gap-3 border-b border-border-default px-4 py-2">
      <Avatar name={member.displayName} size={28} color={color} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{member.displayName}{member.fde ? <span className="text-text-muted"> (FDE{member.fde.homeOrganizationName ? `, ${member.fde.homeOrganizationName}` : ""})</span> : null}</span>
        {member.emailAddress ? <span className="type-small truncate text-text-muted">{member.emailAddress}</span> : null}
      </span>
      <Select label={`${member.displayName}'s role`} value={member.role} options={[...ROLE_OPTIONS]} disabled={!admin} onChange={(role) => onRole(role)} />
      {admin ? (
        <>
          <IconButton ref={more} icon={MoreHorizontal} label={`More for ${member.displayName}`} onClick={() => setMenu((open) => !open)} />
          <Menu label={`${member.displayName} actions`} anchor={more} open={menu} onClose={() => setMenu(false)} align="end">
            <MenuItem destructive onSelect={() => { setMenu(false); setConfirm(true); }}>Remove from organization</MenuItem>
          </Menu>
          <ConfirmDialog
            open={confirm}
            title={`Remove ${member.displayName}?`}
            description="They lose access to shared rabbits, apps and computers. Their own computers stay theirs."
            confirmLabel="Remove"
            onConfirm={() => { setConfirm(false); onRemove(); }}
            onCancel={() => setConfirm(false)}
          />
        </>
      ) : null}
    </div>
  );
}

function RenameDialog({ open, current, onClose, onSave }: { open: boolean; current: string; onClose(): void; onSave(name: string): Promise<void> }) {
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || name.trim() === current) { onClose(); return; }
    setBusy(true);
    await onSave(name);
    setBusy(false);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rename organization"
      width={420}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>Save</Button></>}
    >
      <Field label="Name">{(id) => <Input id={id} value={name} maxLength={200} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void submit(); }} />}</Field>
    </Dialog>
  );
}
