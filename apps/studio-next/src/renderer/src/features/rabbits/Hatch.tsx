import { useEffect, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { Button, Dialog, Field, Input, RabbitAvatar, SegmentedControl, Textarea, TemplateCard } from "@matrix-os/studio-ui";
import { openProfile, useHatch } from "./actions";
import { clientRequestId, rabbitsApi, RabbitsApiError, type HatchInput } from "./api";
import { useRabbits } from "./store";
import { useTemplatesLive } from "./templates-store";

const GROUP_LABEL: Record<string, string> = { coding: "Coding", planning: "Planning", releases: "Releases", support: "Support", ops: "Ops", everyday: "Everyday" };

/**
 * New rabbit (R.3 Hatch · Purpose `3154:117914`, short form): describe the role, or start from a
 * server template. Hatching makes the rabbit on this computer and opens its profile.
 */
export function HatchDialog() {
  const client = useClient();
  const { open, templateId, set } = useHatch();
  const { templates, status } = useTemplatesLive();
  const [mode, setMode] = useState<"describe" | "template">("describe");
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ key: string; draftRequest: string; hatchRequest: string; draft: { draftId: string; revision: number } | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(templateId ? "template" : "describe");
    setPicked(templateId);
    setError(null);
    setBusy(false);
  }, [open, templateId]);

  const close = () => { set(false); setName(""); setPurpose(""); };
  const ready = mode === "template" ? picked !== null : name.trim().length > 0 && purpose.trim().length > 0;

  const hatch = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const input: HatchInput = mode === "template" ? { templateId: picked! } : { name, purpose };
      // A retry of the same input reuses its draft and request ids, so it finishes the same rabbit (and never piles up drafts).
      const key = JSON.stringify(input);
      if (pending.current?.key !== key) pending.current = { key, draftRequest: clientRequestId(), hatchRequest: clientRequestId(), draft: null };
      const attempt = pending.current;
      attempt.draft ??= await rabbitsApi.createDraft(input, attempt.draftRequest);
      const rabbitId = await rabbitsApi.commit(attempt.draft, attempt.hatchRequest);
      pending.current = null;
      await useRabbits.getState().refresh();
      const made = useRabbits.getState().rabbits.find((rabbit) => rabbit.rabbitId === rabbitId);
      notify({ id: "rabbit-hatched", tone: "success", title: `${made?.name ?? "Your rabbit"} hatched` });
      openProfile(shellContext(client), { rabbitId, name: made?.name ?? "Rabbit" });
      close();
    } catch (failure: unknown) {
      const code = failure instanceof RabbitsApiError ? failure.status : 0;
      if (code === 409 || code === 400) pending.current = null;
      setError(code === 429 || code === 409 ? "You have the most unfinished rabbits allowed. Finish or remove one first." : code === 400 || code === 422 ? "Check the name and purpose." : "Couldn’t hatch it. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="New rabbit"
      description="Describe the job. It starts with safe defaults you can change later."
      width={560}
      footer={(
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!ready} loading={busy} onClick={() => void hatch()}>Hatch</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <SegmentedControl label="Start from" value={mode} onChange={(next) => setMode(next === "template" ? "template" : "describe")} options={[{ value: "describe", label: "Describe it" }, { value: "template", label: "A template" }]} />
        {mode === "describe" ? (
          <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void hatch(); }}>
            <Field label="Name">{(id) => <Input id={id} value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Pixel" data-autofocus />}</Field>
            <Field label="What should it do?">{(id) => <Textarea id={id} value={purpose} onChange={(event) => setPurpose(event.target.value)} maxLength={1000} rows={3} placeholder="Keep the landing page fast and fix visual bugs." />}</Field>
            <button type="submit" hidden />
          </form>
        ) : (
          <div role="listbox" aria-label="Templates" className="grid max-h-[320px] grid-cols-2 gap-2 overflow-y-auto">
            {status === "error" ? <span className="type-small text-text-muted">Templates didn’t load.</span> : null}
            {templates.map((template) => (
              <div key={template.templateId} role="option" aria-selected={picked === template.templateId} className="relative">
                <TemplateCard
                  category={GROUP_LABEL[template.group] ?? template.group}
                  title={template.name}
                  description={template.description}
                  onSelect={() => setPicked(template.templateId)}
                  className={`w-full ${picked === template.templateId ? "border-border-strong bg-sidebar-selected" : ""}`}
                />
                <RabbitAvatar fur={template.look.colour} size={26} className="absolute top-2.5 right-2.5" />
              </div>
            ))}
          </div>
        )}
        {error ? <span role="alert" className="type-small text-tint-text-failed">{error}</span> : null}
      </div>
    </Dialog>
  );
}
