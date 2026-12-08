import { useEffect, useRef, useState } from "react";
import { photoMascotLook } from "@matrix-os/brand";
import type { RabbitLook } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { PhotoReadError, readPhotoPixels } from "./photo-pixels.js";

const READ_ERROR: Record<PhotoReadError["reason"], string> = {
  not_image: "That file isn't a photo. Try a JPG, PNG or HEIC image.",
  too_large: "That photo is over 20 MB. Try a smaller one.",
  unreadable: "That photo couldn't be read. Try another one.",
};

type PanelState =
  | { kind: "idle" }
  | { kind: "reading"; name: string }
  | { kind: "ready"; name: string; preview: string; look: RabbitLook }
  | { kind: "error"; message: string };

/** 83.9 Upload a photo → plush-styled look. Made on this computer; the photo is not uploaded or kept. */
export function PhotoLookPanel({ onUse, readPixels = readPhotoPixels }: {
  onUse: (look: RabbitLook) => void;
  readPixels?: (file: Blob) => Promise<ArrayLike<number>>;
}) {
  const [state, setState] = useState<PanelState>({ kind: "idle" });
  const input = useRef<HTMLInputElement | null>(null);
  const attempt = useRef(0);
  const preview = state.kind === "ready" ? state.preview : null;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  // Closing the panel invalidates a decode in flight, so it never creates a preview URL nobody revokes.
  useEffect(() => () => { attempt.current += 1; }, []);

  const choose = () => input.current?.click();
  const read = async (file: File) => {
    const id = ++attempt.current;
    setState({ kind: "reading", name: file.name });
    try {
      const look = photoMascotLook(await readPixels(file));
      if (id !== attempt.current) return;
      if (!look) { setState({ kind: "error", message: READ_ERROR.unreadable }); return; }
      setState({ kind: "ready", name: file.name, preview: URL.createObjectURL(file), look });
    } catch (error: unknown) {
      if (id !== attempt.current) return;
      if (error instanceof PhotoReadError) setState({ kind: "error", message: READ_ERROR[error.reason] });
      else {
        console.warn("[rabbits] photo look failed", error instanceof Error ? error.name : "UnknownError");
        setState({ kind: "error", message: READ_ERROR.unreadable });
      }
    }
  };

  return (
    <div className="matrix-hatch-photo">
      <input ref={input} type="file" accept="image/*" hidden aria-hidden="true" tabIndex={-1}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void read(file); }} />
      {state.kind === "idle" || state.kind === "error" ? (
        <button type="button" className="matrix-hatch-photo-upload" onClick={choose}>
          <span aria-hidden="true">+</span> Upload a photo
        </button>
      ) : null}
      {state.kind === "error" ? <p role="alert" className="matrix-hatch-photo-error">{state.message}</p> : null}
      {state.kind === "reading" ? <p role="status">Styling {state.name}…</p> : null}
      {state.kind === "ready" ? (
        <section className="matrix-hatch-photo-card" aria-label="Your photo, plush-styled">
          <h3>Your photo, plush-styled</h3>
          <div className="matrix-hatch-photo-row">
            <img src={state.preview} alt={state.name} className="matrix-hatch-photo-source" />
            <span aria-hidden="true">→</span>
            <span className="matrix-hatch-photo-result"><RabbitAvatar look={state.look} size={120} /></span>
          </div>
          <p className="matrix-hatch-photo-note">Made on your computer. The photo is not uploaded or kept.</p>
          <div className="matrix-hatch-photo-actions">
            <button type="button" className="matrix-rabbit-back" onClick={choose}>Choose another</button>
            <button type="button" className="matrix-rabbits-primary" onClick={() => { onUse(state.look); setState({ kind: "idle" }); }}>Use this look</button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
