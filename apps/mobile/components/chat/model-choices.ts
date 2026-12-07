import {
  CANONICAL_PROVIDER_PROJECT_REQUIRED_LABEL,
  canonicalChatSafeFailureReason,
  canonicalProviderAvailabilityReasonLabel,
  canonicalProviderFundingState,
  canonicalProviderNeedsProject,
  canonicalProviderModelCanBeSelected,
  canonicalProviderModelRouteLabel,
  MATRIX_PI_CHAT_INSTANCE_ID,
  retiredManagedWorkersAiModel,
  type CanonicalChatModelSelection,
  type CanonicalProviderCatalog,
} from "@matrix-os/contracts";

import type { Provider } from "@/components/ui";
import { catalogSelection, selectionBindingCurrent, startsChats } from "@/lib/canonical-chat-selection";

type Catalog = CanonicalProviderCatalog | null;
type Selection = CanonicalChatModelSelection | null;
type ProviderInstance = CanonicalProviderCatalog["instances"][number];
type ProviderModel = ProviderInstance["models"][number];

const MODEL_VALUE_SEPARATOR = "::";
export const MATRIX_ENGINE_ID = "matrix-ai";

// Matrix's own routes carry the Matrix mark; an agent engine carries its own.
const ENGINE_LOGO: Record<ProviderInstance["driverKind"], Provider> = {
  kernel: "matrix",
  matrix_pi: "matrix",
  matrix_bot: "matrix",
  claude_code: "claude",
  codex: "codex",
  hermes: "hermes",
  openclaw: "openclaw",
  opencode: "opencode",
  pi: "pi",
  antigravity: "antigravity",
};

export interface ModelChoice {
  key: string;
  name: string;
  /** The route the model runs through, then why it cannot run when it cannot. */
  detail: string;
  logo: Provider;
  selected: boolean;
  /** Execution readiness, independent of explicit selection intent. */
  available: boolean;
  /** Explicit choice is permitted even when execution readiness is unavailable. */
  selectable: boolean;
}

export interface ModelEngine {
  id: string;
  label: string;
  logo: Provider;
  models: ModelChoice[];
  /** Why nothing in the engine can run. Null when something can. */
  note: string | null;
}

/** Where the next message would run. A Chat outside a Project cannot use a route that runs only inside one. */
export interface ModelContext {
  hasProject?: boolean;
}

/** The same reviewed copy the computer answers a `project_required` refusal with. */
export const PROJECT_REQUIRED_NOTICE = canonicalChatSafeFailureReason("project_required") ?? "Choose a Project before sending this message.";

export interface ModelNote {
  key: string;
  text: string;
}

export function modelKey(instanceId: string, modelId: string): string {
  return `${instanceId}${MODEL_VALUE_SEPARATOR}${modelId}`;
}

function joined(...parts: (string | null)[]): string {
  return parts.filter(Boolean).join(" · ");
}

/** The route's name without the model's: "Matrix AI" out of "Sonnet 5 · Matrix AI". */
function routeName(instance: ProviderInstance | undefined, modelLabel: string): string {
  const prefix = `${modelLabel} · `;
  const route = canonicalProviderModelRouteLabel(instance, modelLabel);
  return route.startsWith(prefix) ? route.slice(prefix.length) : "";
}

/** Every engine entry of the catalog a chat can be started on. */
function offered(catalog: Catalog): ProviderInstance[] {
  return catalog?.instances.filter(startsChats) ?? [];
}

function canRun(instance: ProviderInstance, model: ProviderModel): boolean {
  return instance.availability === "available" && model.availability === "available";
}

function creditReserved(instance: ProviderInstance): boolean {
  return canonicalProviderFundingState(instance) === "credit_reserved";
}

function blockedReason(instance: ProviderInstance, model: ProviderModel, hasProject: boolean): string | null {
  if (canRun(instance, model)) return canonicalProviderNeedsProject(instance, hasProject) ? CANONICAL_PROVIDER_PROJECT_REQUIRED_LABEL : null;
  if (creditReserved(instance)) return "Credit reserved";
  if (instance.availability === "available") return "Model unavailable";
  return canonicalProviderAvailabilityReasonLabel(instance);
}

function engineIdOf(instance: ProviderInstance): string {
  return ENGINE_LOGO[instance.driverKind] === "matrix" ? MATRIX_ENGINE_ID : instance.id;
}

/** What the catalog says about the saved selection. */
function savedSelection(catalog: Catalog, selection: Selection) {
  const instance = selection ? catalog?.instances.find((candidate) => candidate.id === selection.instanceId) : undefined;
  const model = instance?.models.find((candidate) => candidate.id === selection?.model);
  const listed = instance !== undefined && model !== undefined && startsChats(instance);
  const runnable = listed && canRun(instance, model);
  // A model that runs through the person's own account runs only for a
  // selection that names the account the route runs through now.
  const available = runnable && selection !== null && selectionBindingCurrent(instance, selection);
  const selectable = listed && canonicalProviderModelCanBeSelected(instance, model.id)
    && selection !== null && selectionBindingCurrent(instance, selection);
  const retiredModel = selection?.instanceId === MATRIX_PI_CHAT_INSTANCE_ID
    ? retiredManagedWorkersAiModel(selection.model)
    : undefined;
  return {
    key: selection ? modelKey(selection.instanceId, selection.model) : null,
    instance,
    model,
    available,
    selectable,
    /** The model can run, but not as saved: choosing it again names the account it runs through now. */
    rebind: runnable && !available,
    retiredModel,
    modelLabel: model?.displayName ?? retiredModel?.displayName ?? selection?.model ?? "Models unavailable",
    // A saved model whose credit is held is listed as held instead.
    state: available || (listed && creditReserved(instance)) ? null : catalog ? "unavailable" : "checking",
  };
}

/**
 * A saved model the engine no longer lists. It keeps its place, checked, so
 * its identity is not lost, but it cannot be chosen.
 */
function lostChoice(saved: ReturnType<typeof savedSelection>, engineId: string, listed: ModelChoice[]): ModelChoice[] {
  if (!saved.key || !saved.instance || !saved.state || saved.retiredModel) return [];
  if (engineIdOf(saved.instance) !== engineId || listed.some((model) => model.key === saved.key)) return [];
  return [{
    key: saved.key,
    name: saved.modelLabel,
    detail: joined(routeName(saved.instance, saved.modelLabel), saved.state),
    logo: ENGINE_LOGO[saved.instance.driverKind],
    selected: true,
    available: false,
    selectable: false,
  }];
}

/**
 * The engines the catalog offers, Matrix AI first, each with every model it
 * lists. A model that cannot run stays in the list and says why.
 */
export function modelEngines(catalog: Catalog, selection: Selection, { hasProject = true }: ModelContext = {}): ModelEngine[] {
  const saved = savedSelection(catalog, selection);
  const instances = offered(catalog);
  const engineIds = instances.map(engineIdOf).filter((id, index, ids) => ids.indexOf(id) === index);

  const engines = engineIds.map((id): ModelEngine => {
    const members = instances.filter((instance) => engineIdOf(instance) === id);
    const listed = members.flatMap((instance) => instance.models.map((model): ModelChoice => {
      const key = modelKey(instance.id, model.id);
      const reason = blockedReason(instance, model, hasProject);
      return {
        key,
        name: model.displayName,
        detail: joined(routeName(instance, model.displayName), reason),
        logo: ENGINE_LOGO[instance.driverKind],
        selected: key === saved.key,
        available: reason === null,
        selectable: canonicalProviderModelCanBeSelected(instance, model.id),
      };
    }));
    const models = [...lostChoice(saved, id, listed), ...listed];
    const blocked = members.find((instance) => instance.availability !== "available");
    const needsProject = members.some((instance) => canonicalProviderNeedsProject(instance, hasProject));
    return {
      id,
      label: id === MATRIX_ENGINE_ID ? "Matrix AI" : members[0]!.displayName,
      logo: ENGINE_LOGO[members[0]!.driverKind],
      models,
      note: models.some((model) => model.available) ? null
        : blocked ? canonicalProviderAvailabilityReasonLabel(blocked)
          : needsProject ? CANONICAL_PROVIDER_PROJECT_REQUIRED_LABEL : "Models unavailable",
    };
  });

  return [
    ...engines.filter((engine) => engine.id === MATRIX_ENGINE_ID),
    ...engines.filter((engine) => engine.id !== MATRIX_ENGINE_ID),
  ];
}

/** The engine a newly opened sheet shows: the selection's, else the first with a model to run. */
export function openingEngineId(engines: ModelEngine[]): string | null {
  const engine = engines.find((candidate) => candidate.models.some((model) => model.selected))
    ?? engines.find((candidate) => candidate.note === null)
    ?? engines[0];
  return engine?.id ?? null;
}

export function modelTrigger(catalog: Catalog, selection: Selection, catalogLoading: boolean) {
  const saved = savedSelection(catalog, selection);
  return {
    provider: saved.instance ? ENGINE_LOGO[saved.instance.driverKind] : undefined,
    label: selection
      ? joined(routeName(saved.instance, saved.modelLabel), saved.modelLabel, saved.state)
      : catalogLoading ? "Checking models…" : "Choose a model",
    canChoose: offered(catalog).some((instance) => instance.models.some((model) => canonicalProviderModelCanBeSelected(instance, model.id))),
  };
}

function modelNotes(instances: ProviderInstance[], state: string): ModelNote[] {
  return instances.flatMap((instance) => instance.models.map((model) => ({
    key: modelKey(instance.id, model.id),
    text: joined(canonicalProviderModelRouteLabel(instance, model.displayName), state),
  })));
}

/**
 * The lines under the trigger: whose credit is held, and what to do about a
 * saved model that cannot run. A model that is not chosen and cannot run is
 * marked in the sheet only, so the composer does not warn about it whatever
 * is chosen.
 */
export function modelNotices(catalog: Catalog, selection: Selection, catalogLoading: boolean, { hasProject = true }: ModelContext = {}) {
  const saved = savedSelection(catalog, selection);
  const instances = offered(catalog);
  const reason = !catalog ? "Checking model availability"
    : saved.instance && saved.model && saved.instance.availability !== "available"
      ? canonicalProviderAvailabilityReasonLabel(saved.instance)
      : "Saved model unavailable";
  const remedy = saved.rebind
    ? "Connection changed. Choose the model again or check Agents & providers."
    : `${reason}. Choose another model or check Agents & providers.`;

  return {
    reserved: modelNotes(instances.filter(creditReserved), "Credit reserved"),
    recovery: selection && !saved.available && !catalogLoading ? remedy : null,
    /** The chosen route runs only inside a Project and this Chat has none. */
    project: selectionNeedsProject(catalog, selection, hasProject) ? PROJECT_REQUIRED_NOTICE : null,
  };
}

/** The chosen route runs only inside a Project, and the Chat the next message goes to has none. */
export function selectionNeedsProject(catalog: Catalog, selection: Selection, hasProject: boolean): boolean {
  return canonicalProviderNeedsProject(savedSelection(catalog, selection).instance, hasProject);
}

/**
 * The selection a tap on a model makes, or null when that model cannot be chosen.
 * It carries the values the engine names for its options, among them the
 * account a model run through the person's own subscription is bound to.
 */
export function chosenSelection(catalog: Catalog, key: string): CanonicalChatModelSelection | null {
  const index = key.indexOf(MODEL_VALUE_SEPARATOR);
  if (index < 0) return null;
  const instanceId = key.slice(0, index);
  const modelId = key.slice(index + MODEL_VALUE_SEPARATOR.length);
  const instance = offered(catalog).find((candidate) => candidate.id === instanceId);
  const model = instance?.models.find((candidate) => candidate.id === modelId);
  return instance && model && canonicalProviderModelCanBeSelected(instance, model.id) ? catalogSelection(instance, model.id) : null;
}

/** The saved choice remains selectable with its current account binding. */
export function selectionCanBeChosen(catalog: Catalog, selection: Selection): boolean {
  return savedSelection(catalog, selection).selectable;
}

/** The catalog can run the saved selection as it stands. */
export function selectionCanRun(catalog: Catalog, selection: Selection): boolean {
  return savedSelection(catalog, selection).available;
}
