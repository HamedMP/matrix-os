import { codexCatalogObservation } from "../ai-providers/codex-native-observation.js";
import { timeChatSendStage } from "./send-timing.js";
import { chatCatalogDiscoveryScope, CHAT_SYSTEM_DRIVERS as SYSTEM_DRIVERS, CHAT_CODING_DRIVERS as CODING_DRIVERS } from "./catalog-discovery-scope.js";
import type { ProviderSnapshotReadOptions } from "../ai-providers/snapshot-read-options.js";
import { isRetiredMatrixSdkInstance, matrixSdkRetirementError } from "./matrix-sdk-retirement.js";
import { createNativeExecutionModelResolver } from "./native-execution-model.js";
import {
  botImageTotalMaximumForSelection, botAttachmentInputError, type BotAttachmentMetadata,
  CanonicalChatModelSelectionSchema,
  CanonicalChatSafeErrorSchema,
  CanonicalChatSkillDescriptorSchema,
  CanonicalProviderCatalogSchema,
  CODEX_VERIFIED_NPM_PACKAGE,
  type AgentProviderDescriptor,
  type AgentProviderSummary,
  type AgentRuntimeDescriptor,
  type AiProviderSnapshotV3,
  type CanonicalChatAttachmentKind,
  type CanonicalChatModelSelection,
  type CanonicalChatResourceKind,
  type CanonicalChatSafeError,
  type CanonicalModelDescriptor,
  type CanonicalProviderCatalog,
  type CanonicalProviderDriverKind,
  type CanonicalProviderInstanceDescriptor,
  type CanonicalProviderOptionDescriptor,
  type CanonicalChatSkillDescriptor,
  type CanonicalProviderSetupAction,
  type CanonicalProviderSupport,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { createHash } from "node:crypto";
import {
  readRuntimeSnapshot,
  type AgentRuntimeSettingsSnapshot,
  type AgentRuntimeSource,
} from "../agent-config/service.js";
import type { CodingAgentProviderRegistry } from "../coding-agents/provider-registry.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { AiProviderSnapshotReader } from "../ai-providers/service.js";
import { ProviderSettingsStoreError } from "../ai-providers/provider-settings-errors.js";
import { claudeFallbackCatalog } from "./claude-model-catalog.js";
import { systemModels } from "./system-model-catalog.js";
import { managedPiChatInstances } from "./managed-chat-catalog.js";
import { applyHarnessSettings, configuredSystemModel } from "./harness-catalog-admission.js";
import { CODEX_CHAT_SPEED_OPTION, CODEX_CHAT_STANDARD_SPEED, CODEX_SERVICE_TIER_OPTION } from "./codex-chat-speed.js";
import { fundedSelectionError } from "./funded-chat-error.js";

const ADAPTER_VERSION = "1.0.0";
type SystemDriverKind = typeof SYSTEM_DRIVERS[number];
const MAX_EFFORTS = 4;
const MAX_SKILLS = 64;
const CODING_SETUP: Record<Exclude<CodingDriverKind, "antigravity">, {
  command: string;
  installPackage: string;
  installFlags?: string;
}> = {
  claude_code: {
    command: "claude",
    installPackage: "@anthropic-ai/claude-code@latest",
  },
  codex: {
    command: "codex login --device-auth",
    installPackage: CODEX_VERIFIED_NPM_PACKAGE,
  },
  opencode: {
    command: "opencode",
    installPackage: "opencode-ai@latest",
  },
  pi: {
    command: "pi",
    installPackage: "@earendil-works/pi-coding-agent@1.6.0",
    installFlags: "--ignore-scripts",
  },
};
/** Google's installer command exceeds the 280-character setup-command wire bound,
 * so install and Google sign-in both run from the Agents & providers workflows. */
const ANTIGRAVITY_SETTINGS_ACTION = {
  id: "antigravity_settings",
  kind: "open_settings",
  label: "Agents & providers",
} satisfies CanonicalProviderSetupAction;

type InstanceDraft = Omit<CanonicalProviderInstanceDescriptor, "catalogRevision">;
type CodingDriverKind = typeof CODING_DRIVERS[number];

export interface CodingModelCatalogProjection {
  models: Array<Omit<CanonicalModelDescriptor, "availability">>;
  options: CanonicalProviderOptionDescriptor[];
  defaultModel: string;
  /** Trusted native inventory only. Omitted from every client catalog/last-seen fallback. */
  executionModels?: Record<string, string>;
  /** Server-side support from model/list. Never included in client model descriptors. */
  codexSpeedTiersByModel?: readonly { modelId: string; tiers: readonly string[] }[];
}

export interface ChatProviderCatalogReadOptions {
  includeSettingsSetupActions?: boolean;
}

export interface ChatProviderCatalogService {
  resolveExecutionModel?(principal: RequestPrincipal, selection: CanonicalChatModelSelection): Promise<string | null>;
  getCatalog(principal: RequestPrincipal, selection?: CanonicalChatModelSelection, readOptions?: ChatProviderCatalogReadOptions): Promise<CanonicalProviderCatalog>;
  refresh(principal: RequestPrincipal, readOptions?: ChatProviderCatalogReadOptions): Promise<CanonicalProviderCatalog>;
}

export interface HarnessSettingsSnapshotReader {
  getSnapshot(options?: ProviderSnapshotReadOptions): Promise<ProviderSettingsSnapshot>;
}

export class ProviderCatalogUnavailableError extends Error {
  constructor(readonly retryable: boolean) {
    super("Provider catalog unavailable");
    this.name = "ProviderCatalogUnavailableError";
  }
}

function driverDisplayName(kind: CanonicalProviderDriverKind): string {
  if (kind === "kernel") return "Claude SDK";
  if (kind === "claude_code") return "Claude Code";
  if (kind === "openclaw") return "OpenClaw";
  if (kind === "opencode") return "OpenCode";
  if (kind === "pi" || kind === "matrix_pi") return "Pi";
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function codingDriverKind(provider: AgentProviderSummary): CodingDriverKind | null {
  if (provider.kind === "claude" || provider.id === "claude") return "claude_code";
  if (provider.kind === "codex" || provider.id === "codex") return "codex";
  if (provider.kind === "opencode" || provider.id === "opencode") return "opencode";
  if (provider.kind === "pi" || provider.id === "pi") return "pi";
  if (provider.id === "antigravity") return "antigravity";
  return null;
}

function canonicalAvailability(
  availability: AgentProviderSummary["availability"],
): CanonicalProviderInstanceDescriptor["availability"] {
  if (availability === "available") return "available";
  if (availability === "setup_required" || availability === "installing") return "setup_required";
  if (availability === "auth_required") return "auth_required";
  return "unavailable";
}

function codingSupports(
  driverKind: CodingDriverKind,
  supportedModes: string[],
): CanonicalProviderSupport {
  const isCodex = driverKind === "codex";
  if (driverKind === "antigravity") {
    // Read-only bubblewrap turns: approvals answer agy's permission requests once;
    // there is no steering, structured input, or Matrix tool bridge.
    return {
      rootChat: true, resume: true, cancellation: true, steering: "none",
      attachments: ["file", "structured_ref"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["file", "folder", "project", "task", "app", "terminal_session"],
      interactionModes: ["default"], permissionModes: ["supervised"],
    };
  }
  return {
    rootChat: true,
    resume: true,
    cancellation: true,
    steering: "same_run",
    attachments: driverKind === "pi" || driverKind === "opencode"
      ? ["file", "structured_ref"]
      : ["file", "image", "structured_ref"],
    // Spec 2691: Codex and OpenCode launches carry the scoped Matrix Core MCP server.
    tools: driverKind === "claude_code" ? ["integrations", "custom_mcp"]
      : driverKind === "codex" || driverKind === "opencode" ? ["custom_mcp"] : [],
    approvals: isCodex || driverKind === "claude_code",
    userInput: true,
    worktrees: "optional",
    resources: ["file", "folder", "project", "task", "app", "terminal_session", ],
    interactionModes: supportedModes,
    permissionModes: driverKind === "pi" || driverKind === "opencode"
      ? ["supervised"]
      : ["supervised", "auto_accept_edits", "auto", "full_access"],
  };
}

function codingModels(provider: AgentProviderSummary): CanonicalModelDescriptor[] {
  if (codingDriverKind(provider) === "claude_code") {
    const availability = provider.availability === "available"
      ? "available" as const
      : provider.availability === "auth_required"
        ? "auth_required" as const
        : "unavailable" as const;
    return claudeFallbackCatalog().models.map((model) => ({ ...model, availability }));
  }
  const parsedModel = provider.defaultModel === undefined
    ? null
    : CanonicalChatModelSelectionSchema.shape.model.safeParse(provider.defaultModel);
  // Without a real, parseable model id there is nothing safe to offer: a
  // synthetic placeholder id (e.g. "provider-default") is not a model this
  // driver's CLI actually recognizes, and sending it would fail the turn
  // silently. Report no models instead, exactly like Pi and OpenCode already
  // do -- this only affects Codex, since Claude Code returns its own fixed
  // model list above and never reaches this branch.
  if (parsedModel?.success !== true) return [];
  const id = parsedModel.data;
  const availability = provider.availability === "available"
    ? "available" as const
    : provider.availability === "auth_required"
      ? "auth_required" as const
      : "unavailable" as const;
  return [{
    id,
    displayName: id,
    availability,
    capabilities: ["reasoning", "tools"],
    supportsVision: false,
    supportsToolUse: true,
  }];
}

function codingOptions(provider: AgentProviderSummary): CanonicalProviderOptionDescriptor[] {
  const driverKind = codingDriverKind(provider);
  if (driverKind !== "codex" && driverKind !== "claude_code") return [];
  if (driverKind === "claude_code") return claudeFallbackCatalog().options;
  const efforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
  return [{
    id: "effort",
    label: "Reasoning",
    kind: "enum",
    values: efforts.map((value) => ({
      value,
      label: value === "xhigh" ? "Extra high" : value.charAt(0).toUpperCase() + value.slice(1),
    })),
    defaultValue: "low",
    placement: "composer",
  }];
}

function codingInstance(
  provider: AgentProviderSummary,
  skills: CanonicalChatSkillDescriptor[],
  projectedCatalog?: CodingModelCatalogProjection | null,
  selectedModel?: string,
): InstanceDraft | null {
  const driverKind = codingDriverKind(provider);
  if (driverKind === null) return null;
  const id = `${driverKind}_default`;
  const availability = canonicalAvailability(provider.availability);
  const modelAvailability = provider.availability === "available"
    ? "available" as const
    : provider.availability === "auth_required"
      ? "auth_required" as const
      : "unavailable" as const;
  const models = projectedCatalog?.models.map((model) => ({ ...model, availability: modelAvailability }))
    ?? codingModels(provider);
  const defaultModel = projectedCatalog?.defaultModel;
  const visibleModels = availability === "available" ? models : [];
  const options = projectedCatalog?.options ?? codingOptions(provider);
  const modelSpeedTiers = driverKind === "codex" && selectedModel
    ? projectedCatalog?.codexSpeedTiersByModel?.find((model) => model.modelId === selectedModel)?.tiers ?? []
    : undefined;
  const terminalSetupActions = provider.setupActions.filter((action) => (
    action.kind === "foreground_terminal"
  ));
  return {
    id,
    driverKind,
    displayName: provider.displayName,
    ...(driverKind === "claude_code" ? { connectionLabel: "Claude subscription" } : {}),
    ...(driverKind === "antigravity" ? { connectionLabel: "Antigravity account" } : {}),
    availability,
    // Antigravity's sandbox mounts a project read-only; the owner home is never a workspace.
    workspaceRequirement: driverKind === "antigravity" ? "project_required" : "project_optional",
    models: visibleModels,
    options: availability !== "available" ? [] : options.map((option) => (
      modelSpeedTiers && option.id === CODEX_CHAT_SPEED_OPTION
        ? { ...option, values: option.values?.filter(({ value }) => value === CODEX_CHAT_STANDARD_SPEED || modelSpeedTiers.includes(value)) }
        : option
    )),
    skills,
    commands: [],
    setupActions: terminalSetupActions.length > 0 || availability === "available"
      ? terminalSetupActions
      : missingCodingSetupActions(driverKind),
    supports: codingSupports(driverKind, provider.supportedModes),
    ...(availability === "available" && visibleModels.length > 0 ? {
      defaultSelection: {
        instanceId: id,
        model: visibleModels.some((model) => model.id === defaultModel)
          ? defaultModel!
          : visibleModels[0]!.id,
      },
    } : {}),
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function visibleSetupCommand(command: string): string {
  return `sh -lc ${shellQuote([
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
    command,
  ].join("; "))}`;
}

function missingCodingSetupActions(
  driverKind: CodingDriverKind,
): CanonicalProviderSetupAction[] {
  if (driverKind === "antigravity") return [ANTIGRAVITY_SETTINGS_ACTION];
  const actionId = driverKind === "claude_code" ? "claude" : driverKind;
  const displayName = driverDisplayName(driverKind);
  const setup = CODING_SETUP[driverKind];
  const flags = setup.installFlags ? `${setup.installFlags} ` : "";
  return [{
    id: `${actionId}_install`,
    kind: "foreground_terminal",
    label: `Install ${displayName}`,
    command: visibleSetupCommand(
      `npm install -g ${flags}--prefix "$MATRIX_NODE_PREFIX" ${setup.installPackage}`,
    ),
  }, {
    id: `${actionId}_connect`,
    kind: "foreground_terminal",
    label: `Connect ${displayName}`,
    command: visibleSetupCommand(setup.command),
  }];
}

function unavailableCodingInstance(
  driverKind: CodingDriverKind,
  skills: CanonicalChatSkillDescriptor[],
  inventoryAvailable: boolean,
): InstanceDraft {
  return {
    id: `${driverKind}_default`,
    driverKind,
    displayName: driverDisplayName(driverKind),
    availability: inventoryAvailable ? "setup_required" : "unavailable",
    workspaceRequirement: "project_optional",
    models: [],
    options: [],
    skills,
    commands: [],
    setupActions: inventoryAvailable ? missingCodingSetupActions(driverKind) : [],
    supports: codingSupports(driverKind, []),
  };
}

function systemSupports(driverKind: CanonicalProviderDriverKind): CanonicalProviderSupport {
  return {
    rootChat: true,
    resume: true,
    cancellation: true,
    steering: driverKind === "hermes" || driverKind === "openclaw" ? "same_run" : "none",
    attachments: ["file", "image", "structured_ref"],
    // Hermes reaches the Matrix Core MCP broker through its registered stdio server.
    tools: driverKind === "hermes" ? ["custom_mcp"] : [],
    approvals: false,
    userInput: driverKind === "hermes",
    worktrees: "none",
    resources: ["file", "folder", "project", "task", "app", "terminal_session"],
    interactionModes: ["default"],
    permissionModes: ["full_access"],
  };
}

function systemOptions(
  runtime: CanonicalProviderDriverKind,
  providers: AgentProviderDescriptor[],
): CanonicalProviderOptionDescriptor[] {
  const efforts: string[] = [];
  for (const provider of providers) {
    if (provider.runtime !== runtime) continue;
    for (const model of provider.models) {
      for (const effort of model.efforts) {
        if (!efforts.includes(effort)) efforts.push(effort);
        if (efforts.length === MAX_EFFORTS) break;
      }
      if (efforts.length === MAX_EFFORTS) break;
    }
    if (efforts.length === MAX_EFFORTS) break;
  }
  return efforts.length === 0 ? [] : [{
    id: "effort",
    label: "Reasoning",
    kind: "enum",
    values: efforts.map((effort) => ({
      value: effort,
      label: effort.charAt(0).toUpperCase() + effort.slice(1),
    })),
    placement: "composer",
  }];
}

function systemInstallAction(
  kind: typeof SYSTEM_DRIVERS[number],
): CanonicalProviderSetupAction {
  const displayName = driverDisplayName(kind);
  return {
    id: `${kind}_install`,
    kind: "foreground_terminal",
    label: `Install ${displayName}`,
    command: visibleSetupCommand(
      `/opt/matrix/bin/matrix-agent-runtime-control install ${kind}`,
    ),
  };
}

function systemRepairAction(
  kind: typeof SYSTEM_DRIVERS[number],
): CanonicalProviderSetupAction {
  const displayName = driverDisplayName(kind);
  return {
    id: `${kind}_repair`,
    kind: "foreground_terminal",
    label: `Repair ${displayName}`,
    // Host control's install operation is idempotent: it reruns the pinned
    // installer when the expected executable is absent, which repairs an
    // interrupted install without exposing a second privileged command.
    command: visibleSetupCommand(
      `/opt/matrix/bin/matrix-agent-runtime-control install ${kind}`,
    ),
  };
}

function systemSetupActions(
  kind: typeof SYSTEM_DRIVERS[number],
  runtime: AgentRuntimeDescriptor | undefined,
): CanonicalProviderSetupAction[] {
  const displayName = driverDisplayName(kind);
  if (runtime?.installState === "missing" || runtime?.installState === "installing") {
    return [systemInstallAction(kind)];
  }
  return [{
    id: `${kind}_connect`,
    kind: "foreground_terminal",
    label: `Connect ${displayName}`,
    command: visibleSetupCommand(kind === "openclaw"
      ? "openclaw models auth login --provider openai --device-code --set-default"
      : kind),
  }];
}

function systemAvailability(
  runtime: AgentRuntimeDescriptor | undefined,
  models: CanonicalModelDescriptor[],
  messagingConfigured: boolean,
): CanonicalProviderInstanceDescriptor["availability"] {
  if (runtime === undefined) return "unavailable";
  if (runtime.installState === "missing" || runtime.installState === "installing") return "setup_required";
  if (runtime.selectionState !== "active") return "unavailable";
  if (!messagingConfigured) return "auth_required";
  if (models.some((model) => model.availability === "available")) return "available";
  if (!runtime.configured || models.some((model) => model.availability === "auth_required")) {
    return "auth_required";
  }
  return "unavailable";
}

function systemInstance(input: {
  kind: typeof SYSTEM_DRIVERS[number];
  runtime?: AgentRuntimeDescriptor;
  providers: AgentProviderDescriptor[];
  selectedProvider: string | null;
  selectedModel: string | null;
  configuredModel: string | null;
  messagingConfigured: boolean;
  skills: CanonicalChatSkillDescriptor[];
}): InstanceDraft {
  const id = `${input.kind}_default`;
  const harnessConfigured = input.messagingConfigured
    && input.selectedProvider !== null
    && input.selectedModel !== null;
  const selectedModel = input.selectedProvider && input.selectedModel
    ? `${input.selectedProvider}:${input.selectedModel}`
    : null;
  const preferredModels = [selectedModel, input.configuredModel].filter((model): model is string => model !== null);
  const discoveredModels = systemModels(input.kind, input.providers, preferredModels).map((model) => (
    harnessConfigured || model.availability === "unavailable"
      ? model
      : { ...model, availability: "auth_required" as const }
  ));
  const availability = systemAvailability(input.runtime, discoveredModels, harnessConfigured);
  const models = availability === "available" ? discoveredModels : [];
  const hasSelectedModel = selectedModel !== null
    && models.some((model) => model.id === selectedModel && model.availability === "available");
  return {
    id,
    driverKind: input.kind,
    displayName: input.runtime?.displayName ?? driverDisplayName(input.kind),
    availability,
    workspaceRequirement: "none",
    models,
    options: [],
    skills: input.skills,
    commands: [],
    setupActions: systemSetupActions(input.kind, input.runtime),
    supports: systemSupports(input.kind),
    ...(availability === "available" && hasSelectedModel ? {
      defaultSelection: { instanceId: id, model: selectedModel! },
    } : {}),
  };
}

function catalogRevision(drivers: unknown, instances: unknown): string {
  const digest = createHash("sha256")
    .update(JSON.stringify({ drivers, instances }))
    .digest("hex")
    .slice(0, 24);
  return `catalog_${digest}`;
}


function projectSkills(
  source: Array<{ name: string; description: string }>,
): CanonicalChatSkillDescriptor[] {
  const projected: CanonicalChatSkillDescriptor[] = [];
  const seenIds = new Set<string>();
  let omitted = 0;

  for (const skill of source) {
    if (projected.length >= MAX_SKILLS) break;
    const id = skill.name.trim().toLocaleLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,79}$/.test(id) || seenIds.has(id)) {
      omitted += 1;
      continue;
    }
    const parsed = CanonicalChatSkillDescriptorSchema.safeParse({
      id,
      displayName: skill.name,
      description: skill.description,
      invocation: `/${id}`,
    });
    if (!parsed.success) {
      omitted += 1;
      continue;
    }
    seenIds.add(id);
    projected.push(parsed.data);
  }

  if (omitted > 0) {
    console.warn(`[chat-providers] Omitted ${omitted} invalid or duplicate Skill catalog entries`);
  }
  return projected;
}

export function createChatProviderCatalogService(options: {
  canRecoverNativeConnection?: (principal: RequestPrincipal) => boolean;
  observationScope?: (principal: RequestPrincipal) => "canonical_matrix" | undefined;
  codingProviders: Pick<CodingAgentProviderRegistry, "listProviders" | "invalidate">;
  agentRuntimeSource: AgentRuntimeSource;
  systemRuntimeSources?: Partial<Record<SystemDriverKind, AgentRuntimeSource>>;
  aiProviderSource?: AiProviderSnapshotReader;
  harnessSettingsSource?: HarnessSettingsSnapshotReader;
  executableDriverKinds?: readonly CanonicalProviderDriverKind[];
  credentialedDriverKinds?: readonly CanonicalProviderDriverKind[];
  now?: () => Date;
  driveContextReady?: () => boolean;
  runtimeTimeoutMs?: number;
  skillsSource?: () => Array<{ name: string; description: string }>;
  codingModelCatalogSource?: (
    provider: AgentProviderSummary,
    principal: RequestPrincipal,
  ) => Promise<CodingModelCatalogProjection | null>;
  invalidateCodingModelCatalog?: (principal: RequestPrincipal) => void;
}): ChatProviderCatalogService {
  // Project one current AI observation per catalog read. Explicit refresh used
  // to discard its receipt, then take a second sequential funded observation.
  // Keep refresh mode local to this call; never cache owner/funding authority.
  async function readCatalog(principal: RequestPrincipal, readOptions?: ChatProviderCatalogReadOptions,
    refreshAiProvider = false, selection?: CanonicalChatModelSelection): Promise<CanonicalProviderCatalog> {
    const observationScope = options.observationScope?.(principal);
    const scope = chatCatalogDiscoveryScope(selection, observationScope);
    const nativeCodexIdentityRequired = scope.coding.includes("codex");
    // Coding CLI discovery can outlast the five-second native receipt. Finish
    // it before observing runtime/Settings authority; never retimestamp a
    // receipt or project it against an earlier clock to extend admission.
    const [codingResult] = await Promise.allSettled([
      scope.readCoding ? timeChatSendStage("catalog_coding_inventory", () => options.codingProviders.listProviders(principal)) : Promise.resolve([]),
    ]);
    if (codingResult.status === "rejected") {
      console.warn("[chat-providers] Coding Provider inventory unavailable");
    }
    const coding = codingResult.status === "fulfilled" ? codingResult.value.filter(provider => {
      const kind = codingDriverKind(provider);
      return kind !== null && scope.coding.some(driver => driver === kind);
    }) : [];
    const skills = projectSkills(options.skillsSource?.() ?? []);
    const seenCodingDrivers: CanonicalProviderDriverKind[] = [];
    const codingInstances: InstanceDraft[] = [];
    // The registry bounds provider count. Independent CLI timeouts must not add
    // together; Promise.all preserves registry order even if probes finish out of order.
    const projectedInstances = await Promise.all(coding.map(async (provider) => {
      let projectedCatalog: CodingModelCatalogProjection | null = null;
      if (options.codingModelCatalogSource) {
        try {
          projectedCatalog = await options.codingModelCatalogSource(provider, principal);
        } catch (_error) {
          console.warn("[chat-providers] Coding model catalog unavailable");
        }
      }
      return codingInstance(provider, skills, projectedCatalog, selection?.model);
    }));
    for (const instance of projectedInstances) {
      if (instance === null) continue;
      if (seenCodingDrivers.includes(instance.driverKind)) {
        throw new ProviderCatalogUnavailableError(false);
      }
      seenCodingDrivers.push(instance.driverKind);
      codingInstances.push(instance);
    }

    const systemRuntimeReads = Promise.all(scope.readSystems.map(async (kind) => {
      const source = options.systemRuntimeSources?.[kind];
      if (!source) return [kind, null] as const;
      try {
        return [kind, await readRuntimeSnapshot(source, options.runtimeTimeoutMs)] as const;
      } catch (_error) {
        console.warn(`[chat-providers] ${driverDisplayName(kind)} Provider inventory unavailable`);
        return [kind, null] as const;
      }
    }));
    const [runtimeResult, aiProviderResult, settingsResult, systemRuntimeResult] = await Promise.allSettled([
      scope.readRuntime ? readRuntimeSnapshot(options.agentRuntimeSource, options.runtimeTimeoutMs) : Promise.resolve(undefined),
      scope.readAi ? options.aiProviderSource?.getSnapshot({ ...scope.snapshotOptions, refresh: refreshAiProvider }) ?? Promise.resolve(undefined) : Promise.resolve(undefined),
      timeChatSendStage("catalog_settings_snapshot", async () => options.harnessSettingsSource?.getSnapshot({
        ...(selection || observationScope ? scope.snapshotOptions : {}),
        ...(nativeCodexIdentityRequired ? {
          includeNativeAccountMetadata: true,
          includeNativeAccountUsage: false,
          // A Codex send needs no Claude/Hermes identity probes.
          ...(selection && scope.coding.length === 1 && scope.systems.length === 0 ? { nativeAccountHarnesses: ["codex"] as const } : {}),
          ...(options.canRecoverNativeConnection?.(principal) === true ? { recoverNativeConnection: true } : {}),
        } : {}),
      })),
      systemRuntimeReads,
    ]);
    if (runtimeResult.status === "rejected") {
      console.warn("[chat-providers] System Provider inventory unavailable");
    }
    if (aiProviderResult.status === "rejected") {
      console.warn("[chat-providers] AI Provider inventory unavailable");
    }
    if (settingsResult.status === "rejected") {
      console.warn("[chat-providers] Harness settings unavailable");
      if (selection || (settingsResult.reason instanceof ProviderSettingsStoreError
        && settingsResult.reason.status === 503)) {
        throw new ProviderCatalogUnavailableError(true);
      }
    }

    const snapshot = runtimeResult.status === "fulfilled" ? runtimeResult.value : undefined;
    const systemRuntimeSnapshots = new Map<SystemDriverKind, AgentRuntimeSettingsSnapshot>(
      systemRuntimeResult.status === "fulfilled"
        ? systemRuntimeResult.value.flatMap(([kind, value]) => value === null ? [] : [[kind, value]])
        : [],
    );
    const systemInstances = scope.systems.map((kind) => {
      const nativeSnapshot = systemRuntimeSnapshots.get(kind);
      const instanceSnapshot = nativeSnapshot ?? snapshot;
      return systemInstance({
        kind,
        runtime: instanceSnapshot?.runtime.options.find((runtime) => runtime.id === kind),
        providers: instanceSnapshot?.providers ?? [],
        selectedProvider: instanceSnapshot?.messaging.runtime === kind
          ? instanceSnapshot.messaging.provider
          : null,
        selectedModel: instanceSnapshot?.messaging.runtime === kind
          ? instanceSnapshot.messaging.model
          : null,
        configuredModel: configuredSystemModel(settingsResult.status === "fulfilled" ? settingsResult.value ?? null : null, kind),
        messagingConfigured: instanceSnapshot?.messaging.runtime === kind
          && instanceSnapshot.messaging.configured,
        skills,
      });
    });
    // Antigravity exists only where the gateway registered its confined adapter.
    const completeCodingInstances = scope.coding.flatMap((kind) => {
      const found = codingInstances.find((instance) => instance.driverKind === kind);
      if (found) return [found];
      return kind === "antigravity" ? [] : [unavailableCodingInstance(kind, skills, codingResult.status === "fulfilled")];
    });
    const aiSnapshot = aiProviderResult.status === "fulfilled"
      ? aiProviderResult.value
      : undefined;
    const executableDriverKinds = options.executableDriverKinds;
    const instances = applyHarnessSettings({
      codexObservation: codexCatalogObservation(settingsResult.status === "fulfilled" ? settingsResult.value : null),
      systemRepairAction,
      now: options.now?.() ?? new Date(),
      instances: [
      ...(!selection || scope.managedMatrix ? managedPiChatInstances(aiSnapshot, (options.now?.() ?? new Date()).getTime()) : []),
      ...systemInstances,
      ...completeCodingInstances,
      ],
      settings: settingsResult.status === "fulfilled" ? settingsResult.value ?? null : null,
      settingsRequired: options.harnessSettingsSource !== undefined,
      settingsAvailable: settingsResult.status === "fulfilled",
      includeSettingsSetupActions: readOptions?.includeSettingsSetupActions,
      executableDriverKinds,
      credentialedDriverKinds: options.credentialedDriverKinds,
      aiSnapshot,
    });
    // Availability is finalized by the owner runtime and funding projection.
    // Never advertise a tool when registration-time dependencies are missing.
    if (options.driveContextReady?.()) {
      for (const instance of instances) {
        if (instance.driverKind === "claude_code" && instance.availability === "available") {
          instance.supports = { ...instance.supports, resources: [...instance.supports.resources, "organization_drive"] };
        }
      }
    }
    const driverKinds: CanonicalProviderDriverKind[] = [
      ...(instances.some((instance) => instance.driverKind === "kernel") ? ["kernel" as const] : []),
      ...(instances.some((instance) => instance.driverKind === "matrix_pi") ? ["matrix_pi" as const] : []),
      ...SYSTEM_DRIVERS,
      ...CODING_DRIVERS.filter((kind) => kind !== "antigravity" || instances.some((instance) => instance.driverKind === kind)),
    ];
    const drivers = driverKinds.filter(scope.acceptsDriver).map((kind) => ({
      kind,
      displayName: driverDisplayName(kind),
      adapterVersion: ADAPTER_VERSION,
      capabilityClass: kind === "matrix_pi" || kind === "kernel" || SYSTEM_DRIVERS.includes(kind as typeof SYSTEM_DRIVERS[number])
        ? "system_agent" as const
        : "coding_agent" as const,
    }));
    const revision = catalogRevision(drivers, instances);
    const parsed = CanonicalProviderCatalogSchema.safeParse({
      revision,
      drivers,
      instances: instances.filter(instance => scope.acceptsInstance(instance.id)).map((instance) => ({ ...instance, catalogRevision: revision })),
    });
    if (!parsed.success) {
      const safeIssuePaths = parsed.error.issues.slice(0, 16).map((issue) => (
        `${issue.path.join(".") || "catalog"}:${issue.code}`
      ));
      console.warn(`[chat-providers] Canonical Provider projection failed validation: ${safeIssuePaths.join(",")}`);
      throw new ProviderCatalogUnavailableError(false);
    }
    options.observationScope?.(principal);
    return parsed.data;
  }
  const service: ChatProviderCatalogService = {
    resolveExecutionModel: createNativeExecutionModelResolver(options),
    async refresh(principal, readOptions) {
      if (!options.observationScope?.(principal)) {
        options.invalidateCodingModelCatalog?.(principal);
        options.codingProviders.invalidate(principal.userId);
        options.agentRuntimeSource.invalidate?.();
        for (const source of Object.values(options.systemRuntimeSources ?? {})) {
          source?.invalidate?.();
        }
      }
      return readCatalog(principal, readOptions, true);
    },
    getCatalog(principal, selection, readOptions) {
      return readCatalog(principal, readOptions, false, selection);
    },
  };
  return service;
}

export interface ProviderSelectionRequirements {
  attachments?: CanonicalChatAttachmentKind[];
  attachmentInputs?: BotAttachmentMetadata[];
  resources?: CanonicalChatResourceKind[];
  interactionMode?: string;
  permissionMode?: string;
  approvals?: boolean;
  userInput?: boolean;
  worktree?: boolean;
}

type ProviderSelectionValidation =
  | { ok: true; instance: CanonicalProviderInstanceDescriptor; selection: CanonicalChatModelSelection }
  | { ok: false; error: CanonicalChatSafeError };

function selectionError(
  code: CanonicalChatSafeError["code"],
  safeMessage: string,
  recoveryActions?: CanonicalChatSafeError["recoveryActions"],
): ProviderSelectionValidation {
  return {
    ok: false,
    error: CanonicalChatSafeErrorSchema.parse({
      code,
      safeMessage,
      retryable: false,
      ...(recoveryActions ? { recoveryActions } : {}),
    }),
  };
}

function optionsMatch(
  selection: CanonicalChatModelSelection,
  instance: CanonicalProviderInstanceDescriptor,
): boolean {
  return (selection.options ?? []).every((selected) => {
    if (instance.driverKind === "codex" && selected.id === CODEX_CHAT_SPEED_OPTION
      && selected.value === CODEX_CHAT_STANDARD_SPEED) return true;
    const option = instance.options.find((candidate) => candidate.id === selected.id);
    if (option === undefined) return false;
    if (option.kind === "boolean") return typeof selected.value === "boolean";
    return typeof selected.value === "string"
      && option.values?.some((candidate) => candidate.value === selected.value) === true;
  });
}

function supportsRequirements(
  supports: CanonicalProviderSupport,
  requirements: ProviderSelectionRequirements,
): boolean {
  return (requirements.attachments ?? []).every((value) => supports.attachments.includes(value))
    && (requirements.resources ?? []).every((value) => supports.resources.includes(value))
    && (!requirements.interactionMode || supports.interactionModes.includes(requirements.interactionMode))
    && (!requirements.permissionMode || supports.permissionModes.includes(requirements.permissionMode))
    && (!requirements.approvals || supports.approvals)
    && (!requirements.userInput || supports.userInput)
    && (!requirements.worktree || supports.worktrees !== "none");
}

export function validateChatProviderSelection(input: {
  catalog: CanonicalProviderCatalog;
  selection: CanonicalChatModelSelection;
  boundInstanceId?: string;
  requirements?: ProviderSelectionRequirements;
}): ProviderSelectionValidation {
  const selection = CanonicalChatModelSelectionSchema.safeParse(input.selection);
  if (!selection.success) {
    return selectionError("capability_mismatch", "The selected Provider options are not supported.");
  }
  if (input.boundInstanceId !== undefined
    && input.boundInstanceId !== selection.data.instanceId) {
    return selectionError(
      "provider_instance_locked",
      "This Chat is already bound to another Provider instance.",
      ["fork_chat", "start_new_chat"],
    );
  }
  if (isRetiredMatrixSdkInstance(selection.data.instanceId)) {
    return { ok: false, error: matrixSdkRetirementError() };
  }
  if (selection.data.instanceId === "claude_code_matrix_included") {
    return selectionError("provider_unavailable", "Choose Matrix AI or Claude subscription in a new Chat.", ["start_new_chat"]);
  }
  const instance = input.catalog.instances.find((candidate) =>
    candidate.id === selection.data.instanceId
  );
  if (instance?.availability !== "available") {
    const fundingError = fundedSelectionError(instance);
    if (fundingError) {
      if (!instance?.models.some(candidate => candidate.id === selection.data.model)) {
        return selectionError("model_unavailable", "The selected model is not available.", ["select_provider"]);
      }
      return { ok: false, error: fundingError };
    }
    return selectionError(
      "provider_unavailable",
      "The selected Provider is not available.",
      ["select_provider", "open_setup_terminal"],
    );
  }
  const model = instance.models.find((candidate) => candidate.id === selection.data.model);
  if (model?.availability !== "available") {
    return selectionError("model_unavailable", "The selected model is not available.", ["select_provider"]);
  }
  if (["matrix_pi", "matrix_bot"].includes(instance.driverKind)) {
    const inputError = botAttachmentInputError(input.requirements?.attachmentInputs ?? [], model.supportsVision === true, botImageTotalMaximumForSelection(instance.id, selection.data.options));
    if (inputError) return selectionError("capability_mismatch", inputError);
  }
  if (["matrix_pi", "matrix_bot"].includes(instance.driverKind) && input.requirements?.attachments?.includes("image") && !model.supportsVision) {
    return selectionError("capability_mismatch", "The selected model does not support images.");
  }
  const effectiveSelection = instance.driverKind === "codex" && selection.data.options?.some(({ id }) => id === CODEX_SERVICE_TIER_OPTION)
    ? { ...selection.data, options: selection.data.options.filter(({ id }) => id !== CODEX_SERVICE_TIER_OPTION) }
    : selection.data;
  if (!optionsMatch(effectiveSelection, instance)
    || !supportsRequirements(instance.supports, input.requirements ?? {})) {
    return selectionError("capability_mismatch", "The selected Provider does not support this request.");
  }
  return { ok: true, instance, selection: effectiveSelection };
}
