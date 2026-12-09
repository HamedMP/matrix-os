import { useState } from "react";
import type { AcademyClient } from "@matrix-os/client";
import type { AcademySettings } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Switch } from "../studio/primitives/Switch.js";
import { InfoTip, SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

/** Settings › Academy (spec 2796 §10): tutor, team contribution opt-out and the delete actions. */
export function AcademySettingsPanel({ client }: { client: AcademyClient }) {
  const settings = useSectionResource((signal) => client.settings.get({ signal }), "academy-settings");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings.data) return settings.status === "error" ? <SectionError title="Academy settings unavailable" onRetry={settings.reload} /> : <SectionLoading slow={settings.slow} label="Loading Academy settings" />;
  const current = settings.data;

  const save = (patch: Partial<Omit<AcademySettings, "revision">>) => {
    setSaving(true);
    setError(null);
    client.settings.put({ tutorEnabled: current.tutorEnabled, contributeToTeam: current.contributeToTeam, ...patch, baseRevision: current.revision }).then(
      () => settings.reload(),
      (cause: unknown) => {
        console.warn("[academy] settings write failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Couldn't save. Nothing changed.");
        settings.reload();
      },
    ).finally(() => setSaving(false));
  };

  return (
    <section className="sx-body st-root" aria-label="Academy settings" data-testid="academy-settings">
      {error ? <p role="alert" className="sx-meta">{error}</p> : null}
      <div className="sx-card sx-list-row">
        <span className="sx-card-title">Rabbit tutor</span>
        <span className="sx-spacer" />
        <Switch label="Rabbit tutor" checked={current.tutorEnabled} disabled={saving} onCheckedChange={(on) => save({ tutorEnabled: on })} />
      </div>
      <div className="sx-card sx-list-row">
        <span className="sx-card-title">Share progress with my team</span>
        <InfoTip label="Coarse, weekly and only in groups of 5+. Never transcripts, prompts, paths or cost." />
        <span className="sx-spacer" />
        <Switch label="Share progress with my team" checked={current.contributeToTeam} disabled={saving} onCheckedChange={(on) => save({ contributeToTeam: on })} />
      </div>
      <div className="sx-row-actions">
        <Button tone="studio" variant="secondary" size="sm" disabled>Delete history copy</Button>
        <Button tone="studio" variant="destructive" size="sm" disabled>Delete profile and progress</Button>
      </div>
    </section>
  );
}
