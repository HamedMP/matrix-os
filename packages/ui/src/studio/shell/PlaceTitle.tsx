import { useId, useLayoutEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { Input } from "../../Input.js";

export type RenamePlace = (next: string) => Promise<unknown>;
interface Props {
  kind: "Project" | "Space";
  title: string;
  rename?: RenamePlace;
  className?: string;
}

/** The heading stays in the same position and the host remains the source of truth. */
export function PlaceTitle({ title, kind, rename, className }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const restore = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const editing = draft !== null && !!rename;
  useLayoutEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.select();
    } else if (restore.current) {
      restore.current = false;
      trigger.current?.focus();
    }
  }, [editing]);
  function finish(focus: boolean) {
    restore.current = focus;
    setError(undefined);
    setDraft(null);
  }
  async function commit(focus: boolean) {
    if (!rename || busy.current || draft === null) return;
    const name = draft.trim();
    if (!name || name === title) {
      finish(focus);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await rename(name);
      finish(focus && document.activeElement === field.current);
    } catch (issue) {
      console.warn("[studio] Rename failed", issue instanceof Error ? issue.name : "UnknownError");
      setError("Couldn’t save the name. Try again.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  if (editing)
    return (
      <Input
        id={id}
        ref={field}
        tone="studio"
        className="st-place-editor"
        value={draft}
        maxLength={kind === "Space" ? 120 : 128}
        readOnly={saving}
        aria-busy={saving}
        aria-label={kind + " name"}
        error={error}
        onChange={(event) => {
          setError(undefined);
          setDraft(event.target.value);
        }}
        onBlur={() => {
          if (!error) void commit(false);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !["Escape", "Enter"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (busy.current) return;
          if (event.key === "Escape") finish(true);
          else void commit(true);
        }}
      />
    );
  return (
    <h1 className={className}>
      {rename ? (
        <button
          ref={trigger}
          type="button"
          className="st-place-title"
          title={"Rename " + kind.toLowerCase()}
          onClick={() => setDraft(title)}
        >
          {title}
          <Pencil aria-hidden />
        </button>
      ) : (
        title
      )}
    </h1>
  );
}
