import { createContext, useSyncExternalStore } from "react";

/** Allows portal content to use the same presentation as its Rabbits surface. */
export const RabbitStudioPresentation = createContext(false);

const noTarget = () => null;
const noSubscription = () => () => undefined;

/** Connect the active Rabbits tab to its renderer's optional Studio rail pane. */
export function createStudioRabbitNavigation() {
  const events = new EventTarget();
  let target: HTMLDivElement | null = null;
  const getTarget = () => target;
  const subscribe = (onChange: () => void) => {
    events.addEventListener("change", onChange);
    return () => events.removeEventListener("change", onChange);
  };
  const setTarget = (node: HTMLDivElement | null) => {
    if (target === node) return;
    target = node;
    events.dispatchEvent(new Event("change"));
  };
  function Pane() {
    return <div className="matrix-rabbits-rail-pane" ref={setTarget} />;
  }
  function useTarget(active: boolean) {
    return useSyncExternalStore(active ? subscribe : noSubscription, active ? getTarget : noTarget, noTarget);
  }
  return { Pane, useTarget };
}
