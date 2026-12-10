import { createSettingsDiscoveryDelivery } from "./settings-discovery-delivery.js";
import { settingsRequestTiming } from "./settings-timing.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  CHAT_EXPECTED_TARGET_HEADER,
  parseChatExpectedTargetHeader,
  MATRIX_BEDROCK_SOURCE_ID,
  ProviderDependencyCountsSchema,
  ProviderDiscoveredHarnessIdSchema,
  ProviderHarnessPathInputSchema,
  ProviderManagedCreditObservationSchema,
  ProviderSettingsMutationSchema,
  type ProviderSettingsMutation,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { processRuntimeIdentity, type RuntimeIdentitySource } from "../chat/expected-target.js";
import { projectConnectionModelInputs } from "./connection-model-input-projection.js";
import type { HarnessDiscoveryRuntime } from "./harness-discovery-runtime.js";
import {
  ProviderSettingsStoreError,
  type ProviderSettingsStoreWriter,
} from "./provider-settings-store.js";

const PROVIDER_SETTINGS_BODY_LIMIT = 64 * 1024;
const RefreshQuerySchema = z.enum(["true", "false"]).optional();

const ManagedCreditQuerySchema = z.object({ includeDailyCreditSpend: RefreshQuerySchema }).strict();

function withCapabilities(snapshot: ProviderSettingsSnapshot, include: boolean, includeModels = false,
  includeInventory = false, includeFundingState = false, includeAccountDetails = false, includeChatFunding = false, includeMatrixConnection = false, includeClaudeAccountDetails = false, includeOpenAiConnection = false, includeUpstreamPreference = false,
  includeAllowanceWindows = false, includeDailyCreditSpend = false): ProviderSettingsSnapshot {
  const { matrixOpenAiConnection, matrixModelInventory, matrixAnthropicConnection, upstreamPreference, harnessDiscovery: _harnessDiscovery, ...baseSnapshot } = snapshot;
  const hiddenModels = new Set(includeUpstreamPreference ? [] :
    snapshot.accessSources.find(source => source.id === MATRIX_BEDROCK_SOURCE_ID)?.eligibleModelIds ?? []);
  const publicSnapshot = {
    ...baseSnapshot,
    supportedActions: includeUpstreamPreference
      ? snapshot.supportedActions
      : snapshot.supportedActions.filter((action) => action !== "set_gateway_upstream"),
    ...(includeOpenAiConnection && matrixOpenAiConnection ? { matrixOpenAiConnection: projectConnectionModelInputs(matrixOpenAiConnection) } : {}),
    ...(includeMatrixConnection && matrixAnthropicConnection ? { matrixAnthropicConnection: projectConnectionModelInputs(matrixAnthropicConnection) } : {}),
    ...(includeUpstreamPreference && upstreamPreference ? { upstreamPreference } : {}),
    accounts: snapshot.accounts.map(({ connectionDetails, ...account }) => {
      // Historical details clients have a closed ChatGPT-only plan enum. Email
      // remains compatible; new Claude plan names require their own opt-in.
      let details = connectionDetails;
      if (details?.planName?.startsWith("Claude ") && !includeClaudeAccountDetails) {
        details = { ...details };
        delete details.planName;
      }
      return { ...account, ...(includeAccountDetails && details ? { connectionDetails: details } : {}) };
    }),
    ...(includeInventory && matrixModelInventory ? {
      matrixModelInventory: matrixModelInventory.filter(model => includeUpstreamPreference || model.accessSourceId !== MATRIX_BEDROCK_SOURCE_ID),
    } : {}),
    gatewayPolicy: snapshot.gatewayPolicy && { ...snapshot.gatewayPolicy,
      allowedModelIds: snapshot.gatewayPolicy.allowedModelIds.filter(id => !hiddenModels.has(id)) },
    modelProviders: snapshot.modelProviders.flatMap(provider => {
      const models = provider.models.filter(model => !hiddenModels.has(model.id))
        .map(({ capabilities, ...model }) => includeModels
          ? { ...model, ...(capabilities ? { capabilities } : {}) } : model);
      return provider.models.length > 0 && models.length === 0 ? [] : [{ ...provider, models }];
    }),
    accessSources: snapshot.accessSources.filter(source => includeUpstreamPreference || source.id !== MATRIX_BEDROCK_SOURCE_ID).map(source => {
      const safeReason = source.readiness.safeReason === "credit_reserved" && !includeFundingState
        ? "credit_required" as const
        : source.readiness.safeReason === "budget_exceeded" && !includeChatFunding
          ? "policy" as const : source.readiness.safeReason;
      if (source.usage.kind === "subscription_allowance" && !includeAllowanceWindows) {
        const { windows: _windows, ...usage } = source.usage;
        return { ...source, usage, readiness: { ...source.readiness, safeReason } };
      }
      if (source.usage.kind !== "managed_credit") {
        return { ...source, readiness: { ...source.readiness, safeReason } };
      }
      const { chatAvailability, spentTodayMicrousd, ...baseUsage } = source.usage;
      const usage = { ...baseUsage, ...(includeChatFunding && chatAvailability ? { chatAvailability } : {}),
        ...(includeDailyCreditSpend && spentTodayMicrousd !== undefined ? { spentTodayMicrousd } : {}) };
      return { ...source, usage, readiness: { ...source.readiness, safeReason } };
    }),
    harnesses: snapshot.harnesses.map(({ enablementOrigin: _enablementOrigin, ...harness }) => harness),
  };
  if (include) return { ...publicSnapshot, atomicConnectSupported: snapshot.supportedActions.includes("set_route")
    && snapshot.supportedActions.includes("set_harness_enabled") };
  return {
    ...publicSnapshot,
    harnesses: publicSnapshot.harnesses.map(({ configuredEnabled: _configuredEnabled, configuredAccessSourceId: _configuredAccessSourceId, localObservation: _localObservation, ...harness }) => harness),
    accessSources: publicSnapshot.accessSources.map(({ localObservation: _localObservation, ...source }) => source),
  };
}
const DeleteAccountBodySchema = z.object({
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/),
  dependencyGuard: ProviderDependencyCountsSchema,
  confirmation: z.literal("remove_account"),
}).strict();

export interface ProviderSettingsRouteOptions {
  store: ProviderSettingsStoreWriter;
  runtimeIdentity?: RuntimeIdentitySource;
  harnessDiscovery?: HarnessDiscoveryRuntime;
  harnessDiscoveryEnabled?: () => Promise<boolean>;
  canEditHarnessPaths?: (context: Context) => boolean;
  canReadManagedCredit?: (context: Context) => boolean;
  canReadNativeAccountMetadata?: (context: Context) => boolean;
  canAccessUpstreamPreference?: (context: Context) => boolean;
  getPrincipal: (context: Context) => unknown;
}

function bodyTooLarge(context: Context) {
  return context.json({
    error: { code: "body_too_large", message: "Request body is too large." },
  }, 413);
}

function invalidRequest(context: Context) {
  return context.json({
    error: { code: "invalid_request", message: "Invalid provider settings request." },
  }, 400);
}

function preferenceNotFound(context: Context) {
  return context.json({
    error: { code: "not_found", message: "Provider settings item was not found." },
  }, 404);
}

function authorize(context: Context, options: ProviderSettingsRouteOptions, requireHarnessPathOwner = false): Response | null {
  try {
    const principal = options.getPrincipal(context);
    if (principal) {
      if (requireHarnessPathOwner && !options.canEditHarnessPaths?.(context)) {
        return context.json({ error: { code: "forbidden", message: "Only this computer’s owner can change a harness path." } }, 403);
      }
      if (context.req.method === "GET") return null;
      const expected = parseChatExpectedTargetHeader(context.req.header(CHAT_EXPECTED_TARGET_HEADER));
      if (expected.status === "absent") return null;
      if (expected.status === "invalid") return invalidRequest(context);
      const runtime = (options.runtimeIdentity ?? processRuntimeIdentity)();
      if (!runtime.machineId) {
        return context.json({ error: { code: "provider_settings_unavailable", message: "This computer is unavailable." } }, 503);
      }
      if (typeof principal !== "object" || !("userId" in principal) || principal.userId !== expected.target.ownerId
        || runtime.machineId !== expected.target.machineId || runtime.runtimeSlot !== expected.target.runtimeSlot) {
        return context.json({ error: { code: "provider_settings_unavailable", message: "The computer or account changed. Reload Settings and try again." } }, 409);
      }
      return null;
    }
  } catch (error) {
    console.warn(
      "[provider-settings] Request authentication failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
  }
  return context.json({
    error: { code: "unauthorized", message: "Authentication is required." },
  }, 401);
}

async function readJson(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) {
      console.warn(
        "[provider-settings] Failed to read request body:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
    return undefined;
  }
}

function handleStoreError(context: Context, error: unknown) {
  if (error instanceof ProviderSettingsStoreError) {
    switch (error.code) {
      case "revision_conflict":
        return context.json({
          error: {
            code: "revision_conflict",
            message: "Provider settings changed. Refresh and try again.",
          },
          ...(error.latestRevision === undefined ? {} : { latestRevision: error.latestRevision }),
        }, 409);
      case "not_found":
        return context.json({
          error: { code: "not_found", message: "Provider settings item was not found." },
        }, 404);
      case "account_in_use":
        return context.json({
          error: {
            code: "account_in_use",
            message: "Reassign active chats before removing this account.",
          },
        }, 409);
      case "dependency_unavailable":
      case "lifecycle_unavailable":
      case "runtime_unavailable":
      case "configuration_unavailable":
      case "projection_unavailable":
        return context.json({
          error: {
            code: "provider_settings_unavailable",
            message: "Provider settings are unavailable.",
          },
        }, 503);
      case "invalid_request":
      case "invalid_route":
        return invalidRequest(context);
      case "idempotency_conflict":
        return context.json({
          error: {
            code: "idempotency_conflict",
            message: "This request key was already used for a different change.",
          },
        }, 409);
    }
  }
  console.warn(
    "[provider-settings] Provider settings request failed:",
    error instanceof Error ? error.name : "UnknownError",
  );
  return context.json({
    error: {
      code: "provider_settings_unavailable",
      message: "Provider settings are unavailable.",
    },
  }, 503);
}

export function createProviderSettingsRoutes(options: ProviderSettingsRouteOptions): Hono {
  if (!options.store) throw new Error("Provider settings store is required");
  if (!options.getPrincipal) throw new Error("Provider settings principal resolver is required");

  const app = new Hono();
  const deliverDiscovery = createSettingsDiscoveryDelivery();
  const mutationBodyLimit = bodyLimit({
    maxSize: PROVIDER_SETTINGS_BODY_LIMIT,
    onError: bodyTooLarge,
  });

  app.get("/provider-settings/managed-credit", async (context) => {
    context.header("Cache-Control", "private, no-store");
    const authError = authorize(context, options);
    if (authError) return authError;
    const query = ManagedCreditQuerySchema.safeParse(context.req.query());
    if (!query.success) return invalidRequest(context);
    try {
      if (!options.canReadManagedCredit || !options.store.getManagedCreditObservation) {
        throw new ProviderSettingsStoreError("projection_unavailable", 503);
      }
      if (!options.canReadManagedCredit(context)) return context.json({ error: { code: "forbidden", message: "Access is denied." } }, 403);
      const observed = await options.store.getManagedCreditObservation({ signal: context.req.raw.signal,
        ...(query.data.includeDailyCreditSpend === "true" ? { includeDailyCreditSpend: true } : {}) });
      const validated = ProviderManagedCreditObservationSchema.parse(observed);
      if (query.data.includeDailyCreditSpend !== "true") delete validated.usage.spentTodayMicrousd;
      if (new TextEncoder().encode(JSON.stringify(validated)).byteLength > 16 * 1024) {
        throw new ProviderSettingsStoreError("projection_unavailable", 503);
      }
      return context.json(validated);
    } catch (error) { return handleStoreError(context, error); }
  });

  app.get("/provider-settings", settingsRequestTiming, async (context) => {
    context.header("Cache-Control", "private, no-store");
    const authError = authorize(context, options);
    if (authError) return authError;
    const refresh = RefreshQuerySchema.safeParse(context.req.query("refresh"));
    const accountDetails = RefreshQuerySchema.safeParse(context.req.query("includeAccountDetails"));
    const daily = RefreshQuerySchema.safeParse(context.req.query("includeDailyCreditSpend"));
    if (!daily.success) return invalidRequest(context);
    const allowanceWindows = RefreshQuerySchema.safeParse(context.req.query("includeAllowanceWindows"));
    if (!allowanceWindows.success) return invalidRequest(context);
    const harnessDiscovery = RefreshQuerySchema.safeParse(context.req.query("includeHarnessDiscovery"));
    const discoverySafety = RefreshQuerySchema.safeParse(context.req.query("includeHarnessDiscoverySafety"));
    if (!harnessDiscovery.success || !discoverySafety.success) return invalidRequest(context);
    const claudeAccountDetails = RefreshQuerySchema.safeParse(context.req.query("includeClaudeAccountDetails"));
    const capabilities = RefreshQuerySchema.safeParse(context.req.query("includeCapabilities"));
    const modelCapabilities = RefreshQuerySchema.safeParse(context.req.query("includeModelCapabilities"));
    const fundingState = RefreshQuerySchema.safeParse(context.req.query("includeFundingState"));
    const chatFunding = RefreshQuerySchema.safeParse(context.req.query("includeChatFunding"));
    const inventory = RefreshQuerySchema.safeParse(context.req.query("includeMatrixModelInventory"));
    const openAiConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixOpenAiConnection"));
    const matrixConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixAnthropicConnection"));
    const upstreamPreference = RefreshQuerySchema.safeParse(context.req.query("includeUpstreamPreference"));
    if (!claudeAccountDetails.success || !accountDetails.success || !refresh.success || !capabilities.success || !modelCapabilities.success || !inventory.success || !fundingState.success || !chatFunding.success || !matrixConnection.success || !openAiConnection.success || !upstreamPreference.success) return invalidRequest(context);
    try {
      const ownerMetadata = options.canReadNativeAccountMetadata?.(context) === true;
      const includeDailyCreditSpend = daily.data === "true" && ownerMetadata;
      const ownerPreference = options.canAccessUpstreamPreference?.(context) === true;
      const includeHarnessDiscovery = harnessDiscovery.data === "true" && await options.harnessDiscoveryEnabled?.() === true;
      const canSetPath = includeHarnessDiscovery && options.canEditHarnessPaths?.(context) === true;
      const read = (signal?: AbortSignal) => options.store.getSnapshot({ ...(signal ? {signal} : {}), ...(includeDailyCreditSpend ? { includeDailyCreditSpend } : {}),
        ...(includeHarnessDiscovery && ownerMetadata ? { includeDisabledOpenCodeDiscovery: true } : {}), refresh: refresh.data === "true",
        ...(ownerMetadata ? { includeNativeAccountMetadata: true, recoverNativeConnection: true,
          ...(allowanceWindows.data === "true" ? { backgroundNativeAccountUsage: true } : {}) } : {}) });
      const project = (snapshot: ProviderSettingsSnapshot) => {
        if (options.canReadNativeAccountMetadata && !ownerMetadata) {
          snapshot.accessSources = snapshot.accessSources.map(source => source.id === "owner_openai_profile" || source.id === "owner_claude_profile"
            || source.kind === "harness_profile" && source.harness === "hermes"
            ? { ...source, displayName: source.kind === "harness_profile" ? "Hermes account" : source.displayName,
                usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "read_only", asOf: null } } : source);
          snapshot.accounts = snapshot.accounts.map(account => account.accessSourceId === "owner_claude_profile"
            ? { ...account, displayName: "Claude account" }
            : account.accessSourceId === "owner_openai_profile"
              ? { ...account, displayName: account.authMethod === "api_key" ? "API key" : "Codex account" } : account);
        }
        const projected = withCapabilities(snapshot, capabilities.data === "true", modelCapabilities.data === "true", inventory.data === "true", fundingState.data === "true", ownerMetadata && accountDetails.data === "true", chatFunding.data === "true", ownerMetadata && matrixConnection.data === "true", ownerMetadata && claudeAccountDetails.data === "true", ownerMetadata && openAiConnection.data === "true", ownerPreference && upstreamPreference.data === "true", ownerMetadata && allowanceWindows.data === "true", includeDailyCreditSpend);
        if (includeHarnessDiscovery && options.harnessDiscovery) {
          const discovery = options.harnessDiscovery.snapshot({
            canSetPath: canSetPath && snapshot.access.mode === "writable", refresh: refresh.data === "true",
          });
          // Earlier clients validate the binary discriminator strictly.
          projected.harnessDiscovery = discoverySafety.data === "true" ? discovery : {
            ...discovery,
            harnesses: discovery.harnesses.map(row => row.binary.state === "blocked"
              ? { ...row, binary: { state: "not_found_on_path" } } : row),
          };
        }
        return projected;
      };
      if (ownerMetadata && options.store.getDiscoveryPreview) {
        const principal = options.getPrincipal(context) as { userId?: string } | null;
        if (typeof principal?.userId === "string") {
          const key = JSON.stringify([principal.userId, refresh.data === "true", allowanceWindows.data === "true", includeDailyCreditSpend]);
          return await deliverDiscovery(context, key, read, () => options.store.getDiscoveryPreview!(), project);
        }
      }
      return context.json(project(await read()));
    } catch (error) {
      return handleStoreError(context, error);
    }
  });

  app.put("/provider-settings/harnesses/:id/path", mutationBodyLimit, async (context) => {
    context.header("Cache-Control", "private, no-store");
    const authError = authorize(context, options, true);
    if (authError) return authError;
    try {
      if (!options.harnessDiscovery || !await options.harnessDiscoveryEnabled?.()) return preferenceNotFound(context);
      if (!context.req.header(CHAT_EXPECTED_TARGET_HEADER)) return invalidRequest(context);
      const id = ProviderDiscoveredHarnessIdSchema.safeParse(context.req.param("id"));
      const input = ProviderHarnessPathInputSchema.safeParse(await readJson(context));
      if (!id.success || !input.success) return invalidRequest(context);
      return context.json(await options.harnessDiscovery.setPath(id.data, input.data));
    } catch (error) {
      return handleStoreError(context, error);
    }
  });

  app.post("/provider-settings/actions", mutationBodyLimit, async (context) => {
    const authError = authorize(context, options);
    if (authError) return authError;
    const capabilities = RefreshQuerySchema.safeParse(context.req.query("includeCapabilities"));
    const modelCapabilities = RefreshQuerySchema.safeParse(context.req.query("includeModelCapabilities"));
    const fundingState = RefreshQuerySchema.safeParse(context.req.query("includeFundingState"));
    const chatFunding = RefreshQuerySchema.safeParse(context.req.query("includeChatFunding"));
    const inventory = RefreshQuerySchema.safeParse(context.req.query("includeMatrixModelInventory"));
    const openAiConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixOpenAiConnection"));
    const matrixConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixAnthropicConnection"));
    const upstreamPreference = RefreshQuerySchema.safeParse(context.req.query("includeUpstreamPreference"));
    if (!capabilities.success || !modelCapabilities.success || !inventory.success || !fundingState.success || !chatFunding.success || !matrixConnection.success || !openAiConnection.success || !upstreamPreference.success) return invalidRequest(context);
    const mutation = ProviderSettingsMutationSchema.safeParse(await readJson(context));
    if (!mutation.success) return invalidRequest(context);
    try {
      const ownerPreference = options.canAccessUpstreamPreference?.(context) === true;
      if (mutation.data.type === "set_gateway_upstream" && !ownerPreference) {
        return preferenceNotFound(context);
      }
      const result = await options.store.mutate(mutation.data);
      return context.json({ ...result, snapshot: withCapabilities(result.snapshot, capabilities.data === "true", modelCapabilities.data === "true", inventory.data === "true", fundingState.data === "true", false, chatFunding.data === "true", matrixConnection.data === "true" && options.canReadNativeAccountMetadata?.(context) === true, false, openAiConnection.data === "true" && options.canReadNativeAccountMetadata?.(context) === true, ownerPreference && upstreamPreference.data === "true") });
    } catch (error) {
      return handleStoreError(context, error);
    }
  });

  app.delete("/provider-settings/accounts/:accountId", mutationBodyLimit, async (context) => {
    const authError = authorize(context, options);
    if (authError) return authError;
    const capabilities = RefreshQuerySchema.safeParse(context.req.query("includeCapabilities"));
    const modelCapabilities = RefreshQuerySchema.safeParse(context.req.query("includeModelCapabilities"));
    const fundingState = RefreshQuerySchema.safeParse(context.req.query("includeFundingState"));
    const chatFunding = RefreshQuerySchema.safeParse(context.req.query("includeChatFunding"));
    const inventory = RefreshQuerySchema.safeParse(context.req.query("includeMatrixModelInventory"));
    const openAiConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixOpenAiConnection"));
    const matrixConnection = RefreshQuerySchema.safeParse(context.req.query("includeMatrixAnthropicConnection"));
    const upstreamPreference = RefreshQuerySchema.safeParse(context.req.query("includeUpstreamPreference"));
    if (!capabilities.success || !modelCapabilities.success || !inventory.success || !fundingState.success || !chatFunding.success || !matrixConnection.success || !openAiConnection.success || !upstreamPreference.success) return invalidRequest(context);
    const body = DeleteAccountBodySchema.safeParse(await readJson(context));
    if (!body.success) return invalidRequest(context);
    const mutation = ProviderSettingsMutationSchema.safeParse({
      type: "remove_account",
      expectedRevision: body.data.expectedRevision,
      idempotencyKey: body.data.idempotencyKey,
      accountId: context.req.param("accountId"),
      dependencyGuard: body.data.dependencyGuard,
      confirmation: body.data.confirmation,
    } satisfies ProviderSettingsMutation);
    if (!mutation.success) return invalidRequest(context);
    try {
      const ownerPreference = options.canAccessUpstreamPreference?.(context) === true;
      const result = await options.store.mutate(mutation.data);
      return context.json({ ...result, snapshot: withCapabilities(result.snapshot, capabilities.data === "true", modelCapabilities.data === "true", inventory.data === "true", fundingState.data === "true", false, chatFunding.data === "true", matrixConnection.data === "true" && options.canReadNativeAccountMetadata?.(context) === true, false, openAiConnection.data === "true" && options.canReadNativeAccountMetadata?.(context) === true, ownerPreference && upstreamPreference.data === "true") });
    } catch (error) {
      return handleStoreError(context, error);
    }
  });

  return app;
}
