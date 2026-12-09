import { useSyncExternalStore } from "react";
import "./brain.css";

const changes = new EventTarget();
let target: HTMLDivElement | null = null;

function setTarget(next: HTMLDivElement | null): void {
  target = next;
  changes.dispatchEvent(new Event("change"));
}

function attach(node: HTMLDivElement | null) {
  if (!node) return;
  setTarget(node);
  return () => {
    if (target === node) setTarget(null);
  };
}

function subscribe(listener: () => void): () => void {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

const emptyTarget = () => null;
const currentTarget = () => target;
const subscribeInactive = () => () => undefined;

/** Studio mounts this slot. The focused Brain view supplies its existing navigation. */
export function BrainStudioSidebar() {
  return <div ref={attach} className="mxb-root mxb-root--studio mxb-studio-sidebar" />;
}

export function useBrainStudioSidebar(active: boolean): HTMLDivElement | null {
  return useSyncExternalStore(active ? subscribe : subscribeInactive, active ? currentTarget : emptyTarget, emptyTarget);
}
