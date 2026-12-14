import { ChatError, hostChats } from "@mos/client/chat";
import { AccountId, type ComputerId, Selection, type Effort, type HarnessStatus } from "@mos/contracts";
import { useSyncExternalStore } from "react";

export type HarnessList =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly harnesses: readonly HarnessStatus[] }
  | { readonly kind: "failed"; readonly message: string };

export const localAccount = AccountId.parse("acc_local");
const storageKey = "mos.chat-selection";
const listeners = new Set<() => void>();
const pending: HarnessList = { kind: "loading" };
const lists = new Map<ComputerId, HarnessList>();
const requests = new Map<ComputerId, Promise<readonly HarnessStatus[]>>();
export const loadHarnesses = (id: ComputerId, force = false) => {
  if (!force && lists.has(id)) return;
  const port = hostChats(id);
  if (port.availability !== "available") return;
  const request = port.harnesses();
  requests.set(id, request);
  const publish = (list: HarnessList) => {
    if (requests.get(id) !== request) return;
    lists.set(id, list);
    if (list.kind !== "loading") requests.delete(id);
    for (const listener of listeners) listener();
  };
  publish(pending);
  void request.then(
    (harnesses) => publish({ kind: "ready", harnesses }),
    (error: unknown) =>
      publish({ kind: "failed", message: error instanceof ChatError ? error.message : "Could not check the agents." }),
  );
};
export const useHarnesses = (id: ComputerId) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      loadHarnesses(id);
      return () => listeners.delete(listener);
    },
    () => lists.get(id) ?? pending,
  );

export const ready = (harnesses: readonly HarnessStatus[]) =>
  harnesses.filter((harness) => harness.state === "ready" && harness.models.length > 0);

const remembered = (): Selection | null => {
  try {
    const parsed = Selection.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
};

export const rememberSelection = (selection: Selection) =>
  window.localStorage.setItem(storageKey, JSON.stringify(selection));

const preferredEffort = (efforts: readonly Effort[]): Effort | null =>
  efforts.includes("high") ? "high" : (efforts.at(-1) ?? null);

export const defaultSelection = (harnesses: readonly HarnessStatus[]): Selection | null => {
  const usable = ready(harnesses);
  const saved = remembered();
  const savedHarness = usable.find((harness) => harness.harness === saved?.harness);
  if (saved && savedHarness?.models.some((model) => model.id === saved.model)) return saved;
  const first = usable[0];
  const model = first?.models.find((candidate) => /opus/i.test(candidate.id)) ?? first?.models[0];
  if (!first || !model) return null;
  return { harness: first.harness, accountId: localAccount, model: model.id, effort: preferredEffort(model.efforts) };
};

export const choose = (harnesses: readonly HarnessStatus[], current: Selection, harness: string, modelId: string) => {
  const target = ready(harnesses).find((candidate) => candidate.harness === harness);
  const model = target?.models.find((candidate) => candidate.id === modelId);
  if (!target || !model) return current;
  const effort =
    current.effort && model.efforts.includes(current.effort) ? current.effort : preferredEffort(model.efforts);
  return { harness: target.harness, accountId: localAccount, model: model.id, effort };
};

export const modelName = (harnesses: readonly HarnessStatus[], selection: Selection) =>
  harnesses
    .find((harness) => harness.harness === selection.harness)
    ?.models.find((model) => model.id === selection.model)
    ?.name.replace(/^Claude /, "") ?? selection.model;
