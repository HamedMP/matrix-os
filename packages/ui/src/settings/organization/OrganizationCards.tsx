import type { ReactNode } from "react";
import { Button } from "../../Button.js";
import { SettingsCard, SettingsRow } from "../SettingsRow.js";

interface OrganizationCardProps {
  name: string;
  memberCount: number;
  mark: ReactNode;
  switcher?: ReactNode;
  management?: { changeLogo?: () => void; rename?: () => void };
}

export function OrganizationCard({ name, memberCount, mark, switcher, management }: OrganizationCardProps) {
  return (
    <section className="mx-org-card">
      {management ? (
        <Button type="button" className="mx-org-card__mark" tone="studio" variant="ghost" size="icon"
          aria-label="Change logo" title="Change logo" disabled={!management.changeLogo} onClick={management.changeLogo}>
          {mark}
        </Button>
      ) : mark}
      <div className="mx-org-card__identity">
        <h2>{name}</h2>
        <p>{memberCount} {memberCount === 1 ? "member" : "members"} · shared rabbits and apps</p>
      </div>
      {switcher}
      {management && <Button type="button" tone="studio" variant="outline" size="sm" disabled={!management.rename} onClick={management.rename}>Rename</Button>}
    </section>
  );
}

/** The platform does not yet expose effective values for these organization policies. */
export function OrganizationSharingCard() {
  return (
    <section className="mx-org-sharing" aria-label="Sharing">
      <h3>Sharing</h3>
      <SettingsCard>
        <SettingsRow label="Members can see shared rabbits" control="Unavailable" />
        <SettingsRow label="Members can start agents on shared computers" control="Unavailable" />
      </SettingsCard>
    </section>
  );
}
