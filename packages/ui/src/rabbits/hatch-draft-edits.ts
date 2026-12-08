import { RABBIT_DEFAULT_BUDGET_MICRO_USD, type HatchDraftPayload, type RabbitWorkIdentity } from "@matrix-os/contracts/rabbits";

type WorkIdentity = RabbitWorkIdentity | null | undefined;

export function hatchSettings(payload: HatchDraftPayload) {
  return {
    autonomy: payload.autonomy ?? "ask_risky",
    budget: payload.dailyBudgetMicroUsd === undefined ? RABBIT_DEFAULT_BUDGET_MICRO_USD : payload.dailyBudgetMicroUsd,
    email: payload.workIdentity?.email ?? null,
    slack: payload.workIdentity?.slack ?? null,
    // M6.10 parity: shown on the review, so part of what the owner confirms.
    workHours: payload.workHours ?? null,
    reportsTo: payload.reportsTo ?? null,
  } as const;
}

function rebaseWorkIdentity(base: WorkIdentity, local: WorkIdentity, current: WorkIdentity) {
  const mine = { ...current };
  const theirs = { ...current };
  let conflict = false;
  for (const key of ["email", "slack"] as const) {
    const value = local?.[key];
    if (value === base?.[key]) continue;
    if (value === undefined) delete mine[key];
    else mine[key] = value;
    if (current?.[key] !== base?.[key] && current?.[key] !== value) {
      conflict = true;
    } else if (value === undefined) {
      delete theirs[key];
    } else {
      theirs[key] = value;
    }
  }
  const emptyToNull = (value: RabbitWorkIdentity) => Object.keys(value).length ? value : null;
  return { mine: emptyToNull(mine), theirs: emptyToNull(theirs), conflict };
}

/** Rebase local edits onto a newer draft. Each choice includes both windows' independent edits. */
export function rebaseDraftEdits(base: HatchDraftPayload, local: HatchDraftPayload, current: HatchDraftPayload) {
  const mine: HatchDraftPayload = {};
  const theirs: HatchDraftPayload = {};
  let conflict = false;
  for (const key of Object.keys(local) as Array<keyof HatchDraftPayload>) {
    if (key === "workIdentity") {
      const work = rebaseWorkIdentity(base.workIdentity, local.workIdentity, current.workIdentity);
      mine.workIdentity = work.mine;
      theirs.workIdentity = work.theirs;
      conflict ||= work.conflict;
      continue;
    }
    const value = local[key];
    if (JSON.stringify(value) === JSON.stringify(current[key])) continue;
    Object.assign(mine, { [key]: value });
    if (JSON.stringify(base[key]) !== JSON.stringify(current[key])) conflict = true;
    else Object.assign(theirs, { [key]: value });
  }
  return { mine, theirs, conflict };
}
