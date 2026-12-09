import type { NativeProviderProfileGuard } from "../ai-providers/native-provider-profile-guard.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, relative, join } from "node:path";
import { DEFAULT_ICON_STYLE, loadSkills } from "@matrix-os/kernel";
import { AgentSettingsUpdateSchema, InstalledSkillManifestPathSchema } from "@matrix-os/contracts";
import { ChatAgentRecipeResolverError, discoverChatAgentRecipeSkillsRoot } from "../chat/agent-recipe.js";
import { readInstalledSkillManifest } from "../chat/agent-recipe-skills.js";
import type { ChannelManager } from "../channels/manager.js";
import type { ChannelConfig, ChannelId } from "../channels/types.js";
import { validateApiKeyFormat, validateApiKeyLive, storeApiKey, hasApiKey } from "../onboarding/api-key.js";
import { buildAgentProfileSummary } from "../agent-profile-summary.js";
import {
  KernelEffortSchema,
  KernelModelSchema,
  normalizeKernelEffort,
  normalizeKernelModel,
} from "../kernel-settings.js";
import {
  buildAgentSettingsView,
  hasClaudeLogin,
  readRuntimeSnapshot,
  type AgentRuntimeSource,
} from "../agent-config/service.js";
import {
  isAgentConfigError,
  type AgentConfigErrorKind,
} from "../agent-config/errors.js";
import type { AgentRuntimeController } from "../agent-config/runtime-controller.js";
import { ThemeAccentRejectedError, ThemeConflictError, ThemeInvalidPatchError, ThemeRejectedError, writeLegacyTheme } from "../themes/apply.js";
import type { AiProviderSnapshotReader } from "../ai-providers/service.js";

const DESKTOP_DEFAULTS = {
  background: { type: "wallpaper", name: "matrix-dusk.webp" },
  dock: { position: "left", size: 56, iconSize: 40, autoHide: false },
  pinnedApps: ["__terminal__", "__file-browser__", "__chat__"] as string[],
  iconStyle: DEFAULT_ICON_STYLE,
};

const THEME_DEFAULTS = {};
const RETIRED_DESKTOP_APP_PATHS = new Set(["__workspace__"]);
const SETTINGS_BODY_LIMIT = 256 * 1024;
const AGENT_SETTINGS_BODY_LIMIT = 16 * 1024;

const KernelPatchSchema = z
  .object({
    model: KernelModelSchema.optional(),
    effort: KernelEffortSchema.nullable().optional(),
  })
  .strict();

const DesktopBackgroundSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pattern") }).strict(),
  z.object({ type: z.literal("solid"), color: z.string().min(1).max(128) }).strict(),
  z.object({
    type: z.literal("gradient"),
    from: z.string().min(1).max(128),
    to: z.string().min(1).max(128),
    angle: z.number().finite().optional(),
  }).strict(),
  z.object({ type: z.literal("wallpaper"), name: z.string().min(1).max(255) }).strict(),
  z.object({
    type: z.literal("image"),
    url: z.string().min(1).max(8192),
    fit: z.string().min(1).max(64).optional(),
  }).strict(),
]);

const DesktopDockPatchSchema = z.object({
  position: z.enum(["left", "right", "bottom"]).optional(),
  size: z.number().int().min(16).max(128).optional(),
  iconSize: z.number().int().min(16).max(128).optional(),
  autoHide: z.boolean().optional(),
}).strict();

const DesktopIconSchema = z.object({
  path: z.string().min(1).max(2048),
  x: z.number().int().min(0).max(16_384),
  y: z.number().int().min(0).max(16_384),
}).strict();

const DesktopPatchSchema = z.object({
  background: DesktopBackgroundSchema.optional(),
  dock: DesktopDockPatchSchema.optional(),
  pinnedApps: z.array(z.string().min(1).max(2048)).max(512).optional(),
  iconStyle: z.string().min(1).max(128).optional(),
  dockOrder: z.object({
    userApps: z.array(z.string().min(1).max(2048)).max(512).optional(),
    systemApps: z.array(z.string().min(1).max(2048)).max(512).optional(),
  }).strict().optional(),
  desktopIcons: z.array(DesktopIconSchema).max(512).optional(),
}).strict().refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty");

const WALLPAPER_FILE_EXTENSIONS = new Set([
  ".avif",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".webp",
]);
const CHANNEL_IDS = new Set<ChannelId>([
  "telegram",
  "whatsapp",
  "discord",
  "slack",
  "push",
  "voice",
]);
const CHANNEL_SECRET_KEYS = new Set([
  "token",
  "botToken",
  "appToken",
  "signingSecret",
  "webhookSecret",
  "secret",
  "apiKey",
  "password",
]);

function isValidFilename(name: string): boolean {
  return /^[a-zA-Z0-9_.-]+$/.test(name) && !name.includes("..");
}

function hasSupportedWallpaperExtension(name: string): boolean {
  return (
    !name.startsWith(".") &&
    WALLPAPER_FILE_EXTENSIONS.has(extname(name).toLowerCase())
  );
}

function isVisibleWallpaperFile(entry: { name: string; isFile(): boolean }): boolean {
  return (
    entry.isFile() &&
    hasSupportedWallpaperExtension(entry.name)
  );
}

function isValidChannelId(channelId: string): channelId is ChannelId {
  return CHANNEL_IDS.has(channelId as ChannelId);
}

function redactChannelConfig(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((child) => redactChannelConfig(child));

  const redacted: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (CHANNEL_SECRET_KEYS.has(key)) {
      redacted[key] = child == null ? child : "[redacted]";
    } else if (child && typeof child === "object") {
      redacted[key] = redactChannelConfig(child);
    } else {
      redacted[key] = child;
    }
  }
  return redacted;
}

function containsChannelSecretUpdate(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((child) => containsChannelSecretUpdate(child));

  return Object.entries(value as Record<string, unknown>).some(([key, child]) => (
    CHANNEL_SECRET_KEYS.has(key) || containsChannelSecretUpdate(child)
  ));
}

function isNotFoundError(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";
}

function isBodyLimitError(err: unknown): boolean {
  return err instanceof Error && err.name === "BodyLimitError";
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (err) {
    if (!isNotFoundError(err)) {
      console.warn("[settings] Failed to check file existence:", err);
    }
    return false;
  }
}

async function readJson<T>(path: string, fallback: T, label: string): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf-8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[settings] Failed to read ${label}:`, err);
    }
    return fallback;
  }
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify(data, null, 2) + "\n");
  await rename(tempPath, path);
}

function mergeDesktopDefaults(config: Record<string, unknown>): Record<string, unknown> {
  const dock = typeof config.dock === "object" && config.dock !== null ? config.dock : {};
  const pinnedApps = Array.isArray(config.pinnedApps)
    ? config.pinnedApps.filter((path): path is string => typeof path === "string" && !RETIRED_DESKTOP_APP_PATHS.has(path))
    : DESKTOP_DEFAULTS.pinnedApps;
  const legacyDesktopImport = {
    ...(Object.prototype.hasOwnProperty.call(config, "pinnedApps")
      ? { pinnedApps: Array.isArray(config.pinnedApps) ? pinnedApps : config.pinnedApps }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(config, "desktopIcons")
      ? { desktopIcons: config.desktopIcons }
      : {}),
  };
  return {
    ...DESKTOP_DEFAULTS,
    ...config,
    dock: { ...DESKTOP_DEFAULTS.dock, ...dock },
    pinnedApps,
    legacyDesktopImport,
  };
}

function preserveRetiredPinnedApps(
  currentPinnedApps: unknown,
  visiblePinnedApps: unknown,
): string[] {
  const visible = Array.isArray(visiblePinnedApps)
    ? visiblePinnedApps.filter((path): path is string => typeof path === "string")
    : [...DESKTOP_DEFAULTS.pinnedApps];
  const retired = Array.isArray(currentPinnedApps)
    ? currentPinnedApps.filter((path): path is string => (
      typeof path === "string" && RETIRED_DESKTOP_APP_PATHS.has(path)
    ))
    : [];
  return [...visible, ...retired.filter((path) => !visible.includes(path))];
}

export function createSettingsRoutes(opts: {
  homePath: string;
  channelManager: ChannelManager;
  agentRuntimeSource?: AgentRuntimeSource;
  agentRuntimeController?: AgentRuntimeController;
  aiProviderService?: AiProviderSnapshotReader;
  nativeProviderProfileGuard?: NativeProviderProfileGuard;
}) {
  const {
    homePath,
    channelManager,
    agentRuntimeSource,
    agentRuntimeController,
    aiProviderService,
  } = opts;
  const app = new Hono();
  const configPath = join(homePath, "system/config.json");

  async function readConfig(): Promise<Record<string, unknown>> {
    return readJson(configPath, {}, "config");
  }

  async function readAgentSettingsView() {
    const cfg = await readConfig();
    const handlePath = join(homePath, "system/handle.json");
    const handle = await readJson<Record<string, unknown>>(
      handlePath,
      {},
      "handle",
    );
    let runtimeSnapshot;
    let providerSnapshot;
    if (agentRuntimeSource) {
      try {
        runtimeSnapshot = await readRuntimeSnapshot(agentRuntimeSource);
      } catch (err) {
        console.warn(
          "[settings] Failed to read agent runtime settings:",
          err instanceof Error ? err.name : "UnknownError",
        );
      }
    }
    if (aiProviderService) {
      try {
        providerSnapshot = await aiProviderService.getSnapshot({ refresh: false });
      } catch (err) {
        console.warn(
          "[settings] Failed to read AI provider settings:",
          err instanceof Error ? err.name : "UnknownError",
        );
      }
    }
    return buildAgentSettingsView({
      identity: handle,
      config: cfg,
      claudeLoginAvailable: await hasClaudeLogin(homePath),
      platformCredentialAvailable: typeof process.env.ANTHROPIC_API_KEY === "string"
        && process.env.ANTHROPIC_API_KEY.length > 0,
      runtimeSnapshot,
      providerSnapshot,
    });
  }

  function mapAgentConfigError(kind: AgentConfigErrorKind) {
    if (kind === "agent_config_invalid" || kind === "not_configured") {
      return { status: 400 as const, error: "agent_config_invalid" as const };
    }
    if (kind === "agent_config_conflict") {
      return { status: 409 as const, error: "agent_config_conflict" as const };
    }
    if (kind === "runtime_unavailable" || kind === "invalid_response") {
      return { status: 503 as const, error: "runtime_unavailable" as const };
    }
    return { status: 503 as const, error: "runtime_switch_failed" as const };
  }

  app.get("/channels", async (c) => {
    const cfg = await readConfig();
    const channels = (cfg.channels ?? {}) as Record<string, unknown>;
    const status = channelManager.status();
    const merged: Record<string, unknown> = {};
    for (const [id, config] of Object.entries(channels)) {
      merged[id] = {
        ...(redactChannelConfig(config) as Record<string, unknown>),
        status: status[id] ?? "not configured",
      };
    }
    return c.json(merged);
  });

  app.put("/channels/:id", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    const channelId = c.req.param("id");
    if (!isValidChannelId(channelId)) {
      return c.json({ error: "Invalid channel id" }, 400);
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json<Record<string, unknown>>();
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse channel config request:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    if (containsChannelSecretUpdate(body)) {
      return c.json({ error: "Secret fields cannot be updated here" }, 400);
    }

    const cfg = await readConfig();
    const channels = (cfg.channels ?? {}) as Record<string, Record<string, unknown>>;
    channels[channelId] = { ...channels[channelId], ...body };
    cfg.channels = channels;
    await writeJsonAtomic(configPath, cfg);

    const channelCfg = channels[channelId] as unknown as ChannelConfig;
    try {
      await channelManager.restartChannel(channelId, channelCfg);
    } catch (err) {
      console.warn(`[settings] Failed to restart channel ${channelId}:`, err);
      return c.json({ error: "Failed to restart channel" }, 500);
    }

    const status = channelManager.status();
    return c.json({ ok: true, status: status[channelId] ?? "not configured" });
  });

  app.get("/agent", async (c) => {
    return c.json(await readAgentSettingsView());
  });

  app.get("/agent/summary", async (c) => {
    try {
      return c.json(await buildAgentProfileSummary(homePath));
    } catch (err) {
      console.warn("[settings] Failed to build agent summary:", err);
      return c.json({ error: "Agent summary unavailable" }, 500);
    }
  });

  app.put("/agent", bodyLimit({ maxSize: AGENT_SETTINGS_BODY_LIMIT }), async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (err) {
      if (isBodyLimitError(err)) {
        return c.json({ error: "agent_config_invalid" }, 413);
      }
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse agent config request:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const parsed = AgentSettingsUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "agent_config_invalid" }, 400);
    }
    const hasExtendedMutation = parsed.data.runtime !== undefined
      || parsed.data.provider !== undefined
      || parsed.data.messagingModel !== undefined
      || parsed.data.baseUrl !== undefined;
    if (hasExtendedMutation) {
      if (!agentRuntimeController) {
        return c.json({ error: "runtime_unavailable" }, 503);
      }
      try {
        await agentRuntimeController.update(parsed.data);
        return c.json(await readAgentSettingsView());
      } catch (err) {
        const mapped = mapAgentConfigError(
          isAgentConfigError(err) ? err.kind : "runtime_switch_failed",
        );
        console.warn(
          "[settings] Agent runtime update failed:",
          err instanceof Error ? err.name : "UnknownError",
        );
        return c.json({ error: mapped.error }, mapped.status);
      }
    }
    const kernelPatch = KernelPatchSchema.safeParse({
      model: parsed.data.model,
      effort: parsed.data.effort,
    });
    if (!kernelPatch.success) {
      return c.json({ error: "agent_config_invalid" }, 400);
    }
    if (agentRuntimeController) {
      try {
        const kernel = await agentRuntimeController.updateKernel(kernelPatch.data);
        return c.json({
          ok: true,
          kernel: {
            model: normalizeKernelModel(kernel.model),
            effort: normalizeKernelEffort(kernel.effort),
          },
        });
      } catch (err) {
        const mapped = mapAgentConfigError(
          isAgentConfigError(err) ? err.kind : "runtime_switch_failed",
        );
        console.warn(
          "[settings] Agent kernel update failed:",
          err instanceof Error ? err.name : "UnknownError",
        );
        return c.json({ error: mapped.error }, mapped.status);
      }
    }
    const cfg = await readConfig();
    const kernel = { ...((cfg.kernel ?? {}) as Record<string, unknown>) };
    if (kernelPatch.data.model !== undefined) kernel.model = kernelPatch.data.model;
    if (kernelPatch.data.effort === null) delete kernel.effort;
    else if (kernelPatch.data.effort !== undefined) kernel.effort = kernelPatch.data.effort;
    cfg.kernel = kernel;
    await writeJsonAtomic(configPath, cfg);
    return c.json({
      ok: true,
      kernel: {
        model: normalizeKernelModel(kernel.model),
        effort: normalizeKernelEffort(kernel.effort),
      },
    });
  });

  app.get("/skills", async (c) => {
    const skills = loadSkills(homePath).map((skill) => ({
      name: skill.name,
      file: relative(homePath, skill.sourcePath),
      description: skill.description,
      enabled: true,
    }));
    return c.json(skills);
  });

  app.get("/skills/manifest", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const path = InstalledSkillManifestPathSchema.safeParse(c.req.query("path"));
    if (!path.success) return c.json({ error: "Invalid skill path" }, 400);

    try {
      const skillsRoot = await discoverChatAgentRecipeSkillsRoot().catch((error: unknown) => {
        if (error instanceof ChatAgentRecipeResolverError && error.code === "recipe_unavailable") return undefined;
        throw error;
      });
      const content = await readInstalledSkillManifest({ homePath, skillsRoot }, path.data);
      if (content === null) return c.json({ error: "Skill unavailable" }, 404);
      return c.text(content);
    } catch (error: unknown) {
      console.warn("[settings] Installed skill unavailable:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Skill unavailable" }, 503);
    }
  });

  // --- Desktop config ---

  const desktopPath = join(homePath, "system/desktop.json");
  let desktopWriteQueue: Promise<void> = Promise.resolve();

  function enqueueDesktopWrite<T>(operation: () => Promise<T>): Promise<T> {
    const pending = desktopWriteQueue.then(operation, operation);
    desktopWriteQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  app.get("/desktop", async (c) => {
    const config = await readJson<Record<string, unknown>>(desktopPath, {}, "desktop config");
    return c.json(mergeDesktopDefaults(config));
  });

  app.put("/desktop", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json<Record<string, unknown>>();
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse desktop config request:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    await enqueueDesktopWrite(async () => {
      const current = await readJson<Record<string, unknown>>(desktopPath, {}, "desktop config");
      const desktopBody = { ...body };
      delete desktopBody.legacyDesktopImport;
      await writeJsonAtomic(desktopPath, {
        ...desktopBody,
        pinnedApps: desktopBody.pinnedApps === undefined
          ? current.pinnedApps
          : preserveRetiredPinnedApps(current.pinnedApps, desktopBody.pinnedApps),
      });
    });
    return c.json({ ok: true });
  });

  app.patch("/desktop", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse desktop config patch:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const parsed = DesktopPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid desktop config patch" }, 400);
    }

    const config = await enqueueDesktopWrite(async () => {
      const current = await readJson<Record<string, unknown>>(desktopPath, {}, "desktop config");
      const { dock: dockPatch, ...parsedTopLevelPatch } = parsed.data;
      const topLevelPatch = parsedTopLevelPatch.pinnedApps
        ? {
            ...parsedTopLevelPatch,
            pinnedApps: preserveRetiredPinnedApps(current.pinnedApps, parsedTopLevelPatch.pinnedApps),
          }
        : parsedTopLevelPatch;
      const currentDock = current.dock !== null
        && typeof current.dock === "object"
        && !Array.isArray(current.dock)
        ? current.dock as Record<string, unknown>
        : {};
      const next: Record<string, unknown> = {
        ...current,
        ...topLevelPatch,
        ...(dockPatch ? { dock: { ...currentDock, ...dockPatch } } : {}),
      };
      await writeJsonAtomic(desktopPath, next);
      return mergeDesktopDefaults(next);
    });
    return c.json({ ok: true, config });
  });

  // --- Theme config ---

  const themePath = join(homePath, "system/theme.json");

  app.get("/theme", async (c) => {
    return c.json(await readJson(themePath, THEME_DEFAULTS, "theme config"));
  });

  app.put("/theme", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json<Record<string, unknown>>();
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse theme config request:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Invalid JSON" }, 400);
    try {
      const theme = await writeLegacyTheme(homePath, body);
      return c.json({ ok: true, theme });
    } catch (error: unknown) {
      if (error instanceof ThemeConflictError) return c.json({ error: "Theme changed elsewhere", latestRevision: error.latestRevision }, 409);
      if (error instanceof ThemeInvalidPatchError || error instanceof ThemeRejectedError || error instanceof ThemeAccentRejectedError) {
        return c.json({ error: "Invalid theme change" }, 400);
      }
      throw error;
    }
  });

  // --- Wallpapers ---

  const wallpapersDir = join(homePath, "system/wallpapers");

  app.get("/wallpapers", async (c) => {
    if (!(await fileExists(wallpapersDir))) return c.json({ wallpapers: [] });
    const files = await readdir(wallpapersDir, { withFileTypes: true });
    const wallpapers = files
      .filter(isVisibleWallpaperFile)
      .map((file) => file.name)
      .sort((a, b) => a.localeCompare(b));
    return c.json({ wallpapers });
  });

  app.post("/wallpaper", bodyLimit({ maxSize: 10 * 1024 * 1024 }), async (c) => {
    let body: { name: string; data: string };
    try {
      body = await c.req.json<{ name: string; data: string }>();
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[settings] Failed to parse wallpaper request:", err);
      }
      return c.json({ error: "Invalid JSON" }, 400);
    }
    if (!body.name || !body.data) {
      return c.json({ error: "name and data are required" }, 400);
    }
    if (!isValidFilename(body.name)) {
      return c.json({ error: "Invalid filename" }, 400);
    }
    if (!hasSupportedWallpaperExtension(body.name)) {
      return c.json({ error: "Unsupported wallpaper file type" }, 400);
    }
    await mkdir(wallpapersDir, { recursive: true });
    const filePath = join(wallpapersDir, body.name);
    // Strip data URL prefix (e.g. "data:image/png;base64,") if present
    const raw = body.data.includes(",") ? body.data.split(",")[1] : body.data;
    await writeFile(filePath, Buffer.from(raw, "base64"));
    return c.json({ ok: true });
  });

  app.delete("/wallpaper/:name", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    const name = c.req.param("name");
    if (!isValidFilename(name)) {
      return c.json({ error: "Invalid filename" }, 400);
    }
    const filePath = join(wallpapersDir, name);
    if (!(await fileExists(filePath))) {
      return c.json({ error: "Not found" }, 404);
    }
    await unlink(filePath);
    return c.json({ ok: true });
  });

  // --- API Key ---

  app.get("/api-key/status", async (c) => {
    const hasKey = await hasApiKey(homePath);
    return c.json({ hasKey });
  });

  app.get("/onboarding-status", async (c) => {
    try {
      await access(join(homePath, "system", "onboarding-complete.json"));
      return c.json({ complete: true });
    } catch (err) {
      if (!isNotFoundError(err)) {
        console.warn("[settings] Failed to check onboarding status:", err);
      }
      return c.json({ complete: false });
    }
  });

  app.post("/onboarding-complete", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    const completePath = join(homePath, "system", "onboarding-complete.json");
    try {
      await mkdir(dirname(completePath), { recursive: true });
    } catch (err) {
      console.warn("[settings] Failed to create onboarding directory:", err);
      return c.json({ error: "Unable to update onboarding" }, 500);
    }
    try {
      await writeFile(completePath, JSON.stringify({ completedAt: new Date().toISOString(), source: "shell" }) + "\n", { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        console.warn("[settings] Failed to mark onboarding complete:", err);
        return c.json({ error: "Unable to update onboarding" }, 500);
      }
    }
    return c.json({ ok: true, complete: true });
  });

  app.post("/onboarding-reset", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    const completePath = join(homePath, "system", "onboarding-complete.json");
    try {
      await unlink(completePath);
    } catch (err) {
      if (!isNotFoundError(err)) {
        console.warn("[settings] Failed to reset onboarding:", err);
        return c.json({ error: "Unable to reset onboarding" }, 500);
      }
    }
    return c.json({ ok: true, complete: false });
  });

  app.post("/api-key", bodyLimit({ maxSize: SETTINGS_BODY_LIMIT }), async (c) => {
    let body: { apiKey: string };
    try {
      body = z.object({ apiKey: z.string().trim().min(1).max(4096) }).strict().parse(await c.req.json());
    } catch (err) {
      if (!(err instanceof SyntaxError) && !(err instanceof z.ZodError)) {
        console.warn("[settings] Failed to parse API key request:", err instanceof Error ? err.name : "UnknownError");
      }
      return c.json({ valid: false, error: "Invalid request" }, 400);
    }

    if (!body.apiKey) {
      return c.json({ valid: false, error: "API key is required" }, 400);
    }

    const formatResult = validateApiKeyFormat(body.apiKey);
    if (!formatResult.valid) {
      return c.json(formatResult, 400);
    }

    const liveResult = await validateApiKeyLive(body.apiKey);
    if (!liveResult.valid) {
      return c.json(liveResult, 400);
    }

    try { await storeApiKey(homePath, body.apiKey, opts.nativeProviderProfileGuard); }
    catch (error) {
      console.warn("[settings] Owner key update unavailable:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ valid: false, error: "Unable to update API key" }, 503);
    }
    return c.json({ valid: true });
  });

  return app;
}
