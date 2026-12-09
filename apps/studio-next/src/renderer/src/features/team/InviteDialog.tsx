import { useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Button, Dialog, Field, InfoTip, Select, Textarea } from "@matrix-os/studio-ui";
import { TEAM_INVITE_BATCH_MAX } from "@matrix-os/contracts/team-org";
import { runIfPresent } from "./actions";
import { teamErrorCopy } from "./api";
import { parseEmails, type TeamOrg } from "./model";
import { teamApi } from "./store";

type Role = "org:member" | "org:admin";
/** Invite people by email (spec 2789 R-12). Without a team, it says where teams are made. */
export function InviteDialog({ open, org, onClose }: { open: boolean; org: TeamOrg | null; onClose(): void }) {
  const client = useClient();
  const [text, setText] = useState("");
  const [role, setRole] = useState<Role>("org:member");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const close = () => {
    setText("");
    setError(undefined);
    onClose();
  };

  if (!org) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Make a team first"
        description="Invites go to a team. Create one in Settings, then invite people here."
        footer={(
          <>
            <Button variant="ghost" onClick={close}>Not now</Button>
            <Button variant="primary" onClick={() => { close(); runIfPresent(shellContext(client), "settings.organization", { title: "Organization settings aren't here yet", body: "Create a team at app.matrix-os.com for now." }); }}>Open Settings</Button>
          </>
        )}
      />
    );
  }

  const send = async () => {
    const { valid, invalid } = parseEmails(text);
    if (invalid.length) return setError(`Check ${invalid[0]}.`);
    if (!valid.length) return setError("Add at least one email.");
    if (valid.length > TEAM_INVITE_BATCH_MAX) return setError(`Up to ${TEAM_INVITE_BATCH_MAX} at a time.`);
    setBusy(true);
    setError(undefined);
    try {
      const result = await teamApi().inviteByEmail(org.id, { emailAddresses: valid, role, groupIds: [], kind: "email" });
      shellContext(client).notify({ tone: "success", title: result.invites.length === 1 ? "Invite sent" : `${result.invites.length} invites sent` });
      close();
    } catch (caught: unknown) {
      setError(teamErrorCopy(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Invite people"
      description={`They join ${org.name}.`}
      footer={(
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void send()}>Send invites</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label="Emails" error={error} hint="Separate with commas or new lines.">
          {(id) => (
            <Textarea
              id={id}
              data-autofocus
              rows={3}
              value={text}
              invalid={Boolean(error)}
              placeholder="ines@acme.com, theo@acme.com"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send(); }}
            />
          )}
        </Field>
        <div className="flex items-center gap-2">
          <span className="type-small-medium text-text-primary">Role</span>
          <InfoTip label="About roles">Admins manage members, billing and team settings. Members use shared boards, rabbits and computers.</InfoTip>
          <span className="flex-1" />
          <Select<Role> label="Role" value={role} onChange={setRole} options={[{ value: "org:member", label: "Member" }, { value: "org:admin", label: "Admin" }]} />
        </div>
      </div>
    </Dialog>
  );
}

/** "Copy invite link": mints a 7-day link and copies it. Without a team it opens the explainer. */
export function useCopyInviteLink(org: TeamOrg | null, onNoTeam: () => void): { busy: boolean; run(): Promise<void> } {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    async run() {
      if (!org) return onNoTeam();
      setBusy(true);
      const ctx = shellContext(client);
      try {
        const { url } = await teamApi().createInviteLink(org.id, {});
        await navigator.clipboard.writeText(url);
        ctx.notify({ tone: "success", title: "Invite link copied", body: "Works for 7 days, up to 25 people." });
      } catch (caught: unknown) {
        ctx.notify({ tone: "error", title: "Couldn't copy the invite link", body: teamErrorCopy(caught) });
      } finally {
        setBusy(false);
      }
    },
  };
}
