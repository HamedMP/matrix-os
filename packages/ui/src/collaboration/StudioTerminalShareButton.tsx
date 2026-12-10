import { OrganizationManagementListSchema, OrganizationManagementMembersPageSchema } from "@matrix-os/contracts";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "../Button.js";
import { TeamSharePicker, type TeamShareResource } from "../team/TeamSharePicker.js";
import type { CollaborationDirectApi } from "./direct-api.js";
import { publishStudioTeamTerminalShare, TeamShareError } from "./team-terminal-share.js";

type Props = {
  api: CollaborationDirectApi;
  actorId: string;
  organizationId: string;
  resource: Pick<TeamShareResource, "id" | "runtimeId" | "version" | "name" | "computerName"> & { kind: "terminal" };
};

export function StudioTerminalShareButton(props: Props) {
  const { actorId, organizationId, resource } = props;
  return <ShareButton key={JSON.stringify([actorId, organizationId, resource.runtimeId, resource.id, resource.version])} {...props} />;
}

function ShareButton({ api, actorId, organizationId, resource }: Props) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState<{ name: string; members: { actorId: string; displayName: string }[]; incomplete: boolean }>();
  const [failed, setFailed] = useState(false);
  const loadVersion = useRef(0);
  useEffect(() => () => { loadVersion.current += 1; }, []);

  const load = async () => {
    const version = ++loadVersion.current;
    setFailed(false);
    setDirectory(undefined);
    try {
      const { organizations } = OrganizationManagementListSchema.parse(await api.get("/api/organizations"));
      const org = organizations.find(({ organizationId: id }) => id === organizationId);
      if (!org) throw new Error("Organization unavailable");
      const members: { actorId: string; displayName: string }[] = [];
      let cursor: string | undefined;
      // The organization directory is bounded and scoped to the current membership.
      for (let count = 0; count < 20; count += 1) {
        const path = `/api/organizations/${encodeURIComponent(organizationId)}/members`;
        const page = OrganizationManagementMembersPageSchema.parse(await api.get(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path));
        if (version !== loadVersion.current) return;
        members.push(...page.members.filter((member) => member.actorId !== actorId).map(({ actorId, displayName }) => ({ actorId, displayName })));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      if (version === loadVersion.current) setDirectory({ name: org.name, members, incomplete: Boolean(cursor) });
    } catch (error: unknown) {
      console.warn("[terminal-share] organization directory unavailable", error instanceof Error ? error.name : "UnknownError");
      if (version === loadVersion.current) setFailed(true);
    }
  };

  return <Popover.Root open={open} onOpenChange={(next) => {
    setOpen(next);
    if (next) void load();
    else loadVersion.current += 1;
  }}>
    <Popover.Trigger asChild><Button tone="studio" variant="ghost" size="sm">Share…</Button></Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="end" sideOffset={6} collisionPadding={8}
        className={directory ? "st-root ph-no-capture" : "st-root st-menu ph-no-capture"} aria-label="Share terminal">
        {directory?.incomplete ? <p className="st-menu-label" role="status">Only part of this organization directory is shown.</p> : null}
        {directory ? <TeamSharePicker organization={{ id: organizationId, name: directory.name }} resource={resource}
          members={directory.members} ready onConfirm={(selection) => publishStudioTeamTerminalShare(api, selection, resource.computerName)}
          confirmationError={(error) => error instanceof TeamShareError && error.code === "partial"
            ? "Some people may already have access. Try again to finish sharing." : undefined}
          onDismiss={() => { loadVersion.current += 1; setOpen(false); }} /> : failed ? <p role="alert" className="p-3">Sharing is unavailable for this organization.</p>
          : <p role="status" className="p-3">Loading organization members…</p>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
