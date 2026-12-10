import { Pencil } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Avatar, Button, Dialog, Field, Input, Select, SettingsRow, Switch, Textarea } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { fetchSoul, RestError, restErrorCopy, saveSoul, SOUL_MAX_BYTES } from "../data/rest-api";
import { renameSoul, soulName, soulPreview } from "../data/rest-model";
import { Card, Section } from "../parts";
import { CardNote, HeaderCard } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 3g.14 `3050:13691`). */
const FIGMA_SOUL = "# Matrix\n\nYou are Matrix, Sam's computer. Be direct and brief. Prefer doing over asking, but always ask before spending money, sending messages or deleting anything.\n";

/**
 * 3g.14 Settings · Identity & personality (`3050:13691`): the name the computer uses and its
 * `system/soul.md`, read and saved through the computer's file route (`/files/system/soul.md`,
 * written atomically, 16 KiB cap). Tone, emoji and memory switches have no route yet
 * (studio-next-gaps.md, settings-rest) and show only in the Figma fixture.
 */
export function IdentityPage() {
  const fixture = fixtureActive("figma");
  const [soul, setSoul] = useState<string | null>(fixture ? FIGMA_SOUL : null);
  const [failed, setFailed] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const load = useCallback(async () => {
    try {
      setSoul(await fetchSoul());
      setFailed(null);
    } catch (error: unknown) {
      if (error instanceof RestError && error.code === "not_found") { setSoul(""); return; }
      setFailed(restErrorCopy(error, "the personality"));
    }
  }, []);

  useEffect(() => {
    if (!fixture) void load();
  }, [fixture, load]);

  const save = async (next: string): Promise<boolean> => {
    if (fixture) return true;
    try {
      await saveSoul(next);
      setSoul(next);
      return true;
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't save soul.md", body: error instanceof RestError && error.status === 413 ? "soul.md is limited to 16 KB." : restErrorCopy(error, "the personality") });
      return false;
    }
  };

  const name = (soul !== null ? soulName(soul) : null) ?? "Matrix";
  const preview = soul !== null ? soulPreview(soul) : "";

  return (
    <>
      <HeaderCard
        label="Identity"
        mark={<Avatar name={name} size={40} color="brand" />}
        title={name}
        line="How your computer introduces itself"
        actions={<Button size="sm" variant="outline" disabled={soul === null} onClick={() => setRenaming(true)}>Rename</Button>}
      />
      <Section
        title="Personality"
        className="mt-7"
        action={<Button size="sm" variant="ghost" icon={Pencil} disabled={soul === null} onClick={() => setEditing(true)}>Edit soul.md</Button>}
      >
        {failed && soul === null ? <Card><CardNote>{failed}</CardNote></Card> : (
          <div className="flex min-h-[80px] flex-col gap-2 rounded-[12px] border border-border-default bg-surface-sunken px-3 py-3">
            <span className="type-mono text-text-faint">soul.md</span>
            {soul === null
              ? <span aria-hidden className="h-3 w-2/3 rounded-full bg-sidebar-hover" />
              : <p className="type-body m-0 text-text-primary">{preview || "No personality yet. Edit soul.md to give your computer one."}</p>}
          </div>
        )}
      </Section>
      {fixture ? (
        <Section title="Voice" className="mt-7">
          <Card label="Voice">
            <SettingsRow title="Tone" control={<Select label="Tone" value="direct" options={[{ value: "direct", label: "Direct" }]} onChange={() => undefined} />} />
            <SettingsRow title="Use emoji" control={<Switch label="Use emoji" checked={false} onChange={() => undefined} />} />
            <SettingsRow title="Remember things I tell it" description="Saved locally · editable anytime." control={<Switch label="Remember things I tell it" checked onChange={() => undefined} />} />
          </Card>
        </Section>
      ) : null}
      {renaming && soul !== null ? (
        <NameDialog current={name} onClose={() => setRenaming(false)} onSave={async (next) => { if (await save(renameSoul(soul, next))) setRenaming(false); }} />
      ) : null}
      {editing && soul !== null ? (
        <SoulDialog initial={soul} onClose={() => setEditing(false)} onSave={async (next) => { if (await save(next)) setEditing(false); }} />
      ) : null}
    </>
  );
}

function NameDialog({ current, onClose, onSave }: { current: string; onClose(): void; onSave(name: string): Promise<void> }) {
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || name.trim() === current) { onClose(); return; }
    setBusy(true);
    await onSave(name);
    setBusy(false);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Rename your computer's assistant"
      description="Saved as the name in soul.md."
      width={420}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>Save</Button></>}
    >
      <Field label="Name">{(id) => <Input id={id} value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void submit(); }} />}</Field>
    </Dialog>
  );
}

function SoulDialog({ initial, onClose, onSave }: { initial: string; onClose(): void; onSave(text: string): Promise<void> }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const bytes = new TextEncoder().encode(text).length;
  const tooLarge = bytes > SOUL_MAX_BYTES;
  const submit = async () => {
    if (text === initial) { onClose(); return; }
    setBusy(true);
    await onSave(text);
    setBusy(false);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit soul.md"
      description="How your computer talks and what it always asks before doing."
      width={640}
      footer={(
        <>
          <span className={tooLarge ? "type-small mr-auto text-status-failed" : "type-small mr-auto text-text-faint"}>{Math.ceil(bytes / 1024)} of 16 KB</span>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={tooLarge} onClick={() => void submit()}>Save</Button>
        </>
      )}
    >
      <Textarea aria-label="soul.md" value={text} rows={16} autoFocus spellCheck={false} className="type-mono w-full" onChange={(event) => setText(event.target.value)} />
    </Dialog>
  );
}
