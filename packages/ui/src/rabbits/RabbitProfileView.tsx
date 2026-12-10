import { useContext, useState, type FormEvent } from "react";
import {
  RABBIT_SLIDERS, RabbitTraitChipSchema, sliderBandPhrase,
  type RabbitLifeEvent, type RabbitMemoryItem, type RabbitProfile, type RabbitSliderKey,
} from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "./RabbitAvatar.js";
import { NeedsMeters } from "./NeedsMeters.js";
import { AutonomyControl } from "./AutonomyControl.js";
import { AutonomyPage } from "./AutonomyPage.js";
import { SkillBars } from "./SkillBars.js";
import { ActivityTab } from "./ActivityTab.js";
import { TriggersTab } from "./triggers/TriggersTab.js";
import { SimpleProfileView } from "./SimpleProfileView.js";
import { NeedsYouList } from "./NeedsYouCard.js";
import { NeedsYouFocus } from "./NeedsYouFocus.js";
import { useNeedsYou } from "./use-needs-you.js";
import { RabbitStatePill } from "./RabbitStatePill.js";
import { EmployeeMailbox } from "./EmployeeMailbox.js";
import { RabbitWorkSection } from "./RabbitWorkSection.js";
import { AtSign, Cloud, Laptop, Mail, Server } from "lucide-react";
import type { RabbitsClient } from "./rabbits-client.js";
import { ReportsToField, WorkHoursField, useReportsToRabbits } from "./work-schedule-fields.js";
import { useRabbitProfile } from "./use-rabbit-profile.js";
import type { RabbitProfileFields } from "./profile-edit.js";
import { Button } from "../Button.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";
import { ReadOnlyAutonomy, ReadOnlyMemoryRow, ReadOnlyTraits, ReadOnlyWork, memoryMeta } from "./ProfileReadOnly.js";

const AUTONOMY_LABEL: Record<RabbitProfile["autonomy"], string> = {
  ask_all: "Asks for everything", ask_risky: "Asks before risky steps", act_report: "Act and report", full: "Full autonomy",
};

function TraitsSection({ profile, edit }: { profile: RabbitProfile; edit: (fields: RabbitProfileFields) => void }) {
  const [draft, setDraft] = useState("");
  const add = (event: FormEvent) => {
    event.preventDefault();
    const chip = RabbitTraitChipSchema.safeParse(draft);
    if (!chip.success || profile.traitChips.length >= 5 || profile.traitChips.some((value) => value.toLowerCase() === chip.data.toLowerCase())) return;
    edit({ traitChips: [...profile.traitChips, chip.data] });
    setDraft("");
  };
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-traits">
      <h2 id="rabbit-traits">Traits</h2>
      <ul className="matrix-rabbit-chips">
        {profile.traitChips.map((chip) => (
          <li key={chip}><span>{chip}</span>
            <button type="button" aria-label={`Remove ${chip}`} onClick={() => edit({ traitChips: profile.traitChips.filter((value) => value !== chip) })}>×</button>
          </li>
        ))}
        {profile.traitChips.length < 5 ? <li><form onSubmit={add}>
          <input aria-label="Add a trait" placeholder="Add trait" maxLength={24} value={draft} onChange={(event) => setDraft(event.target.value)} />
        </form></li> : null}
      </ul>
      {RABBIT_SLIDERS.map((slider) => {
        const value = profile.sliders[slider.key as RabbitSliderKey];
        return (
          <label key={slider.key} className="matrix-rabbit-slider">
            <span>{slider.left}</span>
            <input type="range" min={0} max={100} step={1} value={value} aria-label={`${slider.left} to ${slider.right}`}
              aria-valuetext={sliderBandPhrase(slider.key, value)}
              onChange={(event) => edit({ sliders: { ...profile.sliders, [slider.key]: Number(event.target.value) } })} />
            <span>{slider.right}</span>
          </label>
        );
      })}
    </section>
  );
}

function MemoryRow({ item, onPin, onEdit }: { item: RabbitMemoryItem; onPin: () => void; onEdit: (content: string) => Promise<string | null> }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The editor closes only once the server saved the text; a failure keeps it and says why.
  const save = async (text: string) => {
    setSaving(true);
    try {
      const error = await onEdit(text);
      setFailure(error);
      if (!error) setEditing(null);
    } finally {
      setSaving(false);
    }
  };
  if (editing !== null) {
    return (
      <li><form onSubmit={(event) => { event.preventDefault(); if (editing.trim() && !saving) void save(editing.trim()); }}>
        <input aria-label="Edit memory" value={editing} maxLength={4000} onChange={(event) => { setEditing(event.target.value); setFailure(null); }} />
        <button type="submit" disabled={saving}>Save</button><button type="button" onClick={() => { setEditing(null); setFailure(null); }}>Cancel</button>
        {failure ? <p role="alert" className="matrix-rabbits-sidebar-error">{failure}</p> : null}
      </form></li>
    );
  }
  return (
    <li data-pinned={item.pinned || undefined}>
      <span className="matrix-rabbit-memory-text">{item.content}</span>
      <span className="matrix-rabbit-memory-meta">{memoryMeta(item)}</span>
      <button type="button" onClick={onPin} aria-pressed={item.pinned}>{item.pinned ? "Unpin" : "Pin"}</button>
      <button type="button" onClick={() => setEditing(item.content)}>Edit</button>
    </li>
  );
}

function MemoriesSection({ memories, editing, onPin, onEdit }: {
  memories: RabbitMemoryItem[] | null; editing: boolean; onPin: (item: RabbitMemoryItem) => void; onEdit: (item: RabbitMemoryItem, content: string) => Promise<string | null>;
}) {
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-memories">
      <h2 id="rabbit-memories">Memories</h2>
      {memories === null ? null : memories.length === 0 ? <p className="matrix-rabbit-empty-line">Nothing remembered yet.</p> : (
        <ul className="matrix-rabbit-memories">
          {memories.map((item) => editing
            ? <MemoryRow key={item.itemId} item={item} onPin={() => onPin(item)} onEdit={(content) => onEdit(item, content)} />
            : <ReadOnlyMemoryRow key={item.itemId} item={item} />)}
        </ul>
      )}
    </section>
  );
}

function LifeEvents({ events }: { events: RabbitLifeEvent[] | null }) {
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-life">
      <h2 id="rabbit-life">Life events</h2>
      <ul className="matrix-rabbit-events">
        {(events ?? []).map((event) => <li key={event.kind}>{event.label} · {new Date(event.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</li>)}
      </ul>
    </section>
  );
}

type ProfileState = ReturnType<typeof useRabbitProfile>;

function HomeIcon({ kind }: { kind: RabbitProfile["home"]["kind"] }) {
  const Icon = kind === "local" ? Laptop : kind === "ssh" ? Server : Cloud;
  return <Icon aria-hidden="true" size={18} />;
}

function ProfileHeader({ profile, state, onRetire, editing, onToggleEdit }: {
  profile: RabbitProfile; state: ProfileState; onRetire?: (profile: RabbitProfile) => void; editing: boolean; onToggleEdit?: () => void;
}) {
  const studio = useContext(RabbitStudioPresentation);
  const paused = profile.status.state === "paused";
  return (
    <header className="matrix-rabbit-profile-head">
      <RabbitAvatar look={profile.look} size={64} />
      <div className="matrix-rabbit-profile-identity">
        <h1>{profile.name} {profile.pronouns ? <span className="matrix-rabbit-pronouns">{profile.pronouns}</span> : null}</h1>
        <div className="matrix-rabbit-pills">
          <span className="matrix-rabbit-pill" data-tone="career">Career · {profile.career}</span>
          <RabbitStatePill status={profile.status} now={new Date()} where={profile.home.label} />
          <span className="matrix-rabbit-pill">Autonomy · {AUTONOMY_LABEL[profile.autonomy]}</span>
        </div>
      </div>
      <div className="matrix-rabbit-profile-actions">
        {state.saving ? <span className="matrix-rabbit-saving" role="status">Saving…</span> : null}
        {/* The rabbit is the built-in assistant: Pause would save without effect, so it is offered only to resume. */}
        {!profile.isMatrixRabbit || paused ? <button type="button" onClick={paused ? state.resume : state.pause}>{paused ? "Resume" : "Pause"}</button> : null}
        {onRetire && !profile.isMatrixRabbit ? <button type="button" onClick={() => onRetire(profile)}>Retire</button> : null}
        {onToggleEdit ? <Button variant="ghost" size="sm" tone={studio ? "studio" : undefined} aria-pressed={editing} onClick={onToggleEdit}>{editing ? "Done" : "Edit"}</Button> : null}
      </div>
    </header>
  );
}

function SaveNotice({ state }: { state: ProfileState }) {
  if (state.conflict) {
    return (
      <div className="matrix-rabbits-stale" role="alert">
        This rabbit changed somewhere else. Your edit is still shown.
        <button type="button" onClick={state.useMine}>Use mine</button>
        <button type="button" onClick={state.useTheirs}>Use theirs</button>
      </div>
    );
  }
  return state.error ? (
    <div className="matrix-rabbits-stale" role="alert">
      {state.error}{state.held ? <button type="button" onClick={state.retry}>Retry</button> : null}
    </div>
  ) : null;
}

/** M6.10 parity on the profile: Works and Reports to, saved like every other profile field (optimistic, revision-checked). */
function WorkScheduleFields({ profile, client, edit }: { profile: RabbitProfile; client: RabbitsClient; edit: (fields: RabbitProfileFields) => void }) {
  const rabbits = useReportsToRabbits(client, profile.rabbitId);
  return <>
    <WorkHoursField value={profile.workHours ?? null} onChange={(workHours) => edit({ workHours })} />
    <ReportsToField key={profile.reportsTo ? `${profile.reportsTo.kind}:${profile.reportsTo.ref}` : "none"} value={profile.reportsTo ?? null}
      rabbits={rabbits} onChange={(reportsTo) => edit({ reportsTo })} />
  </>;
}

/** Read-only by default (live Figma R.2); `editing` swaps in the editors. The rabbit keeps its built-in copy either way. */
function FullProfile({ profile, state, client, rabbitId, editing, onOpenAutonomy }: {
  profile: RabbitProfile; state: ProfileState; client: RabbitsClient; rabbitId: string; editing: boolean; onOpenAutonomy: () => void;
}) {
  return (
    <div className="matrix-rabbit-profile-columns">
      <div>
        {profile.isMatrixRabbit ? (
          <section className="matrix-rabbit-section" aria-labelledby="rabbit-builtin">
            <h2 id="rabbit-builtin">Personality</h2>
            <p className="matrix-rabbit-caption">The rabbit is your built-in assistant. Its personality and autonomy are built in; you can change its look.</p>
          </section>
        ) : editing ? <TraitsSection profile={profile} edit={state.edit} /> : <ReadOnlyTraits profile={profile} />}
        <section className="matrix-rabbit-section" aria-labelledby="rabbit-needs">
          <h2 id="rabbit-needs">Needs</h2>
          <NeedsMeters needs={profile.needs} />
        </section>
        {profile.isMatrixRabbit ? null : editing ? <AutonomyControl profile={profile} onChange={state.setAutonomy} /> : <ReadOnlyAutonomy autonomy={profile.autonomy} onOpen={onOpenAutonomy} />}
      </div>
      <div>
        {profile.isMatrixRabbit ? null : editing ? (
          <RabbitWorkSection work={state.work}>
            <p className="matrix-rabbit-caption">{profile.home.dedicated && profile.home.computerId ? "Own computer" : "Shared computer"}</p>
            <WorkScheduleFields profile={profile} client={client} edit={state.edit} />
          </RabbitWorkSection>
        ) : <ReadOnlyWork profile={profile} client={client} />}
        {profile.employee && client.mailbox ? <EmployeeMailbox name={profile.name} key={rabbitId} api={client.mailbox} rabbitId={rabbitId} /> : null}
        <section className="matrix-rabbit-section" aria-labelledby="rabbit-skills">
          <h2 id="rabbit-skills">Skills</h2>
          <p className="matrix-rabbit-caption">Bars fill only from measured results</p>
          <SkillBars client={client} rabbitId={rabbitId} />
        </section>
        <section className="matrix-rabbit-section" aria-labelledby="rabbit-aspirations">
          <h2 id="rabbit-aspirations">Aspirations</h2>
          {profile.aspirations.length === 0 ? <p className="matrix-rabbit-empty-line">No aspirations yet.</p> : (
            <ul className="matrix-rabbit-aspirations">{profile.aspirations.map((aspiration) => <li key={aspiration}>{aspiration}<span>Not measured yet</span></li>)}</ul>
          )}
        </section>
      </div>
      <div>
        <section className="matrix-rabbit-section" aria-labelledby="rabbit-inventory">
          <h2 id="rabbit-inventory">Inventory</h2>
          {/* R.2 tiles: where it runs and the work identities it acts with. Connected tools join when grants are listed here. */}
          <ul className="matrix-rabbit-inventory-tiles" aria-label="Inventory">
            <li><HomeIcon kind={profile.home.kind} />{profile.home.label}</li>
            {profile.workIdentity?.email ? <li><Mail aria-hidden="true" size={18} />{`${profile.workIdentity.email.split("@")[0]}@`}</li> : null}
            {profile.workIdentity?.slack ? <li><AtSign aria-hidden="true" size={18} />{profile.workIdentity.slack}</li> : null}
          </ul>
        </section>
        <MemoriesSection memories={state.memories} editing={editing} onPin={state.pinMemory} onEdit={state.editMemory} />
        <LifeEvents events={state.events} />
      </div>
    </div>
  );
}

const VIEWS = [{ id: "profile", label: "Profile" }, { id: "simple", label: "Simple" }, { id: "activity", label: "Activity" }, { id: "triggers", label: "Triggers" }] as const;

/** R.2 Rabbit profile: identity, traits, needs, skills, aspirations, inventory, memories, life events; plus Simple (R.12) and Activity (3d.3). */
export function RabbitProfileView({ client, rabbitId, onBack, onRetire, onOpenChat }: {
  client: RabbitsClient;
  rabbitId: string;
  onBack: () => void;
  onRetire?: (profile: RabbitProfile) => void;
  onOpenChat?: (chatId: string) => void;
}) {
  const state = useRabbitProfile(client, rabbitId);
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("profile");
  const [editing, setEditing] = useState(false);
  const needs = useNeedsYou(client, rabbitId, state.reload);
  const [focusSetAside, setFocusSetAside] = useState(false);
  const [autonomyPage, setAutonomyPage] = useState(false);
  const profile = state.profile;
  if (!profile) {
    return (
      <div className="matrix-rabbit-profile" aria-busy={state.loading}>
        <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back to rabbits</button>
        {state.error ? <div className="matrix-rabbits-error" role="alert"><p>{state.error}</p><button type="button" onClick={state.reload}>Retry</button></div> : null}
      </div>
    );
  }
  if (autonomyPage) return <AutonomyPage profile={profile} onChange={state.setAutonomy} onBack={() => setAutonomyPage(false)} notice={<SaveNotice state={state} />} />;
  // R.10: a rabbit waiting on its owner opens on the focused card until it is answered or set aside.
  if (!focusSetAside && needs.items && needs.items.length > 0) {
    return <NeedsYouFocus profile={profile} needs={needs} onOpenChat={onOpenChat} onDismiss={() => setFocusSetAside(true)} />;
  }
  return (
    <div className="matrix-rabbit-profile">
      <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back to rabbits</button>
      <ProfileHeader profile={profile} state={state} onRetire={onRetire} editing={editing}
        onToggleEdit={view === "profile" ? () => setEditing((current) => !current) : undefined} />
      <SaveNotice state={state} />
      <NeedsYouList needs={needs} profileRevision={profile.revision} onOpenChat={onOpenChat} />
      <div className="matrix-rabbit-tabs" role="tablist" aria-label="Rabbit views">
        {VIEWS.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={view === entry.id} onClick={() => setView(entry.id)}>{entry.label}</button>)}
      </div>
      {view === "activity" ? <>
        <p className="matrix-rabbit-run-location">
          <HomeIcon kind={profile.home.kind} />
          <span>Runs on {profile.home.label}</span>
          {profile.home.kind === "local" ? <span className="matrix-rabbit-caption">Pauses when this computer sleeps</span> : null}
        </p>
        <ActivityTab client={client} rabbitId={rabbitId} {...(onOpenChat ? { onOpenChat } : {})} />
      </> : null}
      {view === "triggers" ? <TriggersTab client={client} rabbitId={rabbitId} name={profile.name} /> : null}
      {view === "simple" ? <SimpleProfileView profile={profile} edit={state.edit} /> : null}
      {view === "profile" ? <FullProfile profile={profile} state={state} client={client} rabbitId={rabbitId} editing={editing} onOpenAutonomy={() => setAutonomyPage(true)} /> : null}
    </div>
  );
}
