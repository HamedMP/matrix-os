import { useEffect, useState } from "react";

export type ReadyDoor = "brain" | "studio" | "desktop";
const DOORS: ReadonlyArray<{ id: ReadyDoor; title: string; detail: string }> = [
  { id: "brain", title: "Meet your brain", detail: "Tell Matrix what you are working on." },
  { id: "studio", title: "Open Studio", detail: "Run agents across your computers." },
  { id: "desktop", title: "Open Desktop", detail: "Apps, files and your browser." },
];

/**
 * L4.4 (Figma 3183:123970): shown once, only after the gateway health check
 * passed. A 70 ms settle, then one accent pulse (the hitstop), skipped under
 * reduced motion.
 */
export function ComputerReady({ onDoor }: { onDoor(door: ReadyDoor): void }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 70);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="mx-ready" data-settled={settled ? "true" : undefined}>
      <h1 className="mx-ready__title">Your Matrix computer is ready</h1>
      <p className="mx-ready__lede">Pick where to start. You can switch any time.</p>
      <div className="mx-ready__doors">
        {DOORS.map((door, index) => (
          <button key={door.id} type="button" className="mx-ready__door" autoFocus={index === 1} onClick={() => onDoor(door.id)}>
            <strong>{door.title}</strong>
            <span>{door.detail}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
