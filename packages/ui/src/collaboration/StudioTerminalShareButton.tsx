import { readTeamShareOrganization, type TeamShareOrganizationDirectory } from "@matrix-os/client";
import type { TeamTerminalOwnerEntry } from "@matrix-os/contracts";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "../Button.js";
import { TeamSharePicker, type TeamShareResource } from "../team/TeamSharePicker.js";
import type { CollaborationDirectApi } from "./direct-api.js";
import { StudioTerminalOwnerPresence } from "./StudioTerminalOwnerPresence.js";
import { publishStudioTeamTerminalShare, TeamShareError } from "./team-terminal-share.js";

type Props = {
  api: CollaborationDirectApi;
  actorId: string;
  organizationId: string;
  ownerEntry?: TeamTerminalOwnerEntry;
  resource: Pick<TeamShareResource, "id" | "runtimeId" | "version" | "name" | "computerName"> & { kind: "terminal" };
};

export function StudioTerminalShareButton(props: Props) {
  const { actorId, organizationId, resource } = props;
  const bindingKey = JSON.stringify([actorId, organizationId, resource.runtimeId, resource.id, resource.version]);
  const { ownerEntry } = props;
  return <>
    {ownerEntry && `${ownerEntry.ref.workspaceId}:${ownerEntry.ref.tabId}` === resource.id
      ? <StudioTerminalOwnerPresence key={`${bindingKey}:${ownerEntry.scopeId}`} {...props} entry={ownerEntry} /> : null}
    <ShareButton key={bindingKey} {...props} />
  </>;
}

function ShareButton({ api, actorId, organizationId, resource }: Props) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState<TeamShareOrganizationDirectory>();
  const [failed, setFailed] = useState(false);
  const loadVersion = useRef(0);
  useEffect(() => () => { loadVersion.current += 1; }, []);

  const load = async () => {
    const version = ++loadVersion.current;
    setFailed(false);
    setDirectory(undefined);
    try {
      const current = () => version === loadVersion.current;
      const next = await readTeamShareOrganization(api, organizationId, actorId, current);
      if (next && current()) setDirectory(next);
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
