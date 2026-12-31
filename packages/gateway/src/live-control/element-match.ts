import type { LiveControlElement } from "@matrix-os/contracts/live-control";

export type ElementResolution =
  | { ok: true; element: LiveControlElement }
  | { ok: false; reason: "unknown_element" | "screen_changed" };

const identity = (element: LiveControlElement) => `${element.role.trim().toLowerCase()}\u0000${element.name.trim().replace(/\s+/g, " ").toLowerCase()}`;

/**
 * Finds, in a fresh observation, the control a command was planned against.
 *
 * A control is the same one when its role and name match and it holds the same
 * place among the controls that share both. If the count of such twins changed,
 * the one the planner meant cannot be known, so nothing is acted on.
 */
export function resolveElement(planned: readonly LiveControlElement[], index: number, fresh: readonly LiveControlElement[]): ElementResolution {
  const target = planned.find((element) => element.index === index);
  if (!target) return { ok: false, reason: "unknown_element" };
  const key = identity(target);
  const before = planned.filter((element) => identity(element) === key);
  const after = fresh.filter((element) => identity(element) === key);
  if (after.length === 0 || after.length !== before.length) return { ok: false, reason: "screen_changed" };
  return { ok: true, element: after[before.indexOf(target)]! };
}
