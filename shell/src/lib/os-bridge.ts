import { isAppGalleryInventoryIdentity } from "@matrix-os/contracts/app-gallery-bridge-policy";
import {
  CollaborationParticipantSchema,
  CollaborativeAppParticipantSchema,
  APP_BRIDGE_STORED_VALUE_PREFIX,
  MAX_APP_CAPABILITY_BYTES,
  MAX_APP_DATABASE_REQUEST_BYTES,
  MAX_APP_KV_REQUEST_BYTES,
  type CollaborationParticipant,
} from "@matrix-os/contracts";
import { APP_FILES_BRIDGE_PATH, MAX_APP_FILE_REQUEST_BYTES } from "@matrix-os/contracts/app-files";
import { buildFilesBridgeSource } from "./os-bridge-files";
import { buildOfficeHomeBridgeSource, MAX_OFFICE_HOME_REQUEST_BYTES, OFFICE_HOME_BRIDGE_PATH } from "./os-bridge-office";
import { createMatrixClient, type MatrixClient } from "@matrix-os/client";
import { STUDIO_V2_FLAG_NAMES, type StudioV2Flag } from "@matrix-os/contracts/public-api";

/**
 * `MatrixOS.features` (spec 2773 F2, WS-10): a read-only snapshot of the
 * owner's Studio v2 flags for sandboxed apps, from the same `system.describe`
 * the SDK reads. Off until the first read succeeds.
 */
export type BridgeFeatures = Readonly<Record<StudioV2Flag, boolean>>;
export const BRIDGE_FEATURES_REFRESH_MS = 60_000;
const allOff = (): Record<StudioV2Flag, boolean> =>
  Object.fromEntries(STUDIO_V2_FLAG_NAMES.map((flag) => [flag, false])) as Record<StudioV2Flag, boolean>;
let bridgeFeatures: Record<StudioV2Flag, boolean> = allOff();
let bridgeFeaturesReadAt = Number.NEGATIVE_INFINITY;
let bridgeClient: MatrixClient | null = null;

export function sanitizeBridgeFeatures(input: unknown): BridgeFeatures {
  const out = allOff();
  if (input && typeof input === "object") {
    for (const flag of STUDIO_V2_FLAG_NAMES) out[flag] = (input as Record<string, unknown>)[flag] === true;
  }
  return out;
}

async function refreshBridgeFeatures(): Promise<void> {
  try {
    bridgeClient ??= createMatrixClient({ platformUrl: "", gatewayUrl: "", auth: { kind: "session" } });
    bridgeFeatures = { ...sanitizeBridgeFeatures((await bridgeClient.describe({ timeoutMs: 5_000 })).flags) };
  } catch (err: unknown) {
    console.warn("[os-bridge] feature snapshot unavailable", err instanceof Error ? err.name : "UnknownError");
  }
}

/** The last snapshot; starts a background refresh when it is older than a minute. */
export function readBridgeFeatures(): BridgeFeatures {
  if (typeof window !== "undefined" && Date.now() - bridgeFeaturesReadAt >= BRIDGE_FEATURES_REFRESH_MS) {
    bridgeFeaturesReadAt = Date.now();
    void refreshBridgeFeatures();
  }
  return bridgeFeatures;
}

export type BridgeMessage =
  | { type: "os:generate"; app: string; payload: { context: string } }
  | { type: "os:navigate"; app: string; payload: { route: string; context?: string } }
  | { type: "os:read-data"; app: string; payload: { key: string } }
  | { type: "os:write-data"; app: string; payload: { key: string; value: string } }
  | { type: "os:open-app"; app: string; payload: { name: string; path: string } };

export interface BridgeHandler {
  sendToKernel: (text: string) => void;
  fetchData: (
    action: "read" | "write",
    app: string,
    key: string,
    value: string | undefined,
  ) => unknown | Promise<unknown>;
  openApp?: (name: string, path: string) => void;
}

export interface BridgeMessageValidation {
  expectedSource?: MessageEventSource | null;
  expectedOrigins?: ReadonlySet<string>;
  expectedApp?: string;
}

export const THEME_VAR_MAP: Record<string, string> = {
  "--background": "--matrix-bg",
  "--foreground": "--matrix-fg",
  "--card": "--matrix-card",
  "--card-foreground": "--matrix-card-fg",
  "--popover": "--matrix-popover",
  "--popover-foreground": "--matrix-popover-fg",
  "--secondary": "--matrix-secondary",
  "--secondary-foreground": "--matrix-secondary-fg",
  "--muted": "--matrix-muted",
  "--muted-foreground": "--matrix-muted-fg",
  "--primary": "--matrix-primary",
  "--primary-foreground": "--matrix-primary-fg",
  "--forest": "--matrix-brand-primary",
  "--deep": "--matrix-brand-deep",
  "--ember": "--matrix-accent",
  "--ember-foreground": "--matrix-accent-fg",
  "--destructive": "--matrix-destructive",
  "--success": "--matrix-success",
  "--warning": "--matrix-warning",
  "--border": "--matrix-border",
  "--input": "--matrix-input",
  "--ring": "--matrix-ring",
  "--font-sans": "--matrix-font-sans",
  "--font-mono": "--matrix-font-mono",
  "--radius": "--matrix-radius",
};

const THEME_VAR_ALIASES: Record<string, string> = {
  "--matrix-card": "--matrix-card-bg",
  "--matrix-input": "--matrix-input-bg",
};

export type ThemeVars = Record<string, string>;
export type AppBridgeStudioTheme = { theme: "light" | "dark" };

/**
 * Values are stored in the envelope shared with Electron Desktop
 * (`@matrix-os/contracts/app-data`), so either host reads the other's writes.
 */
export { encodeAppDataValue as encodeBridgeStoredValue, decodeAppDataValue as decodeBridgeStoredValue } from "@matrix-os/contracts/app-data";

function replyToDataRequest(event: MessageEvent, request: () => unknown | Promise<unknown>): void {
  const port = event.ports[0];
  if (!port) {
    try {
      void Promise.resolve(request()).catch((err: unknown) => {
        console.warn(
          "[os-bridge] data request failed without a reply port:",
          err instanceof Error ? err.message : String(err),
        );
      });
    } catch (err: unknown) {
      console.warn(
        "[os-bridge] data request failed without a reply port:",
        err instanceof Error ? err.message : String(err),
      );
    }
    return;
  }
  void Promise.resolve()
    .then(request)
    .then((value) => port.postMessage({ ok: true, value }))
    .catch((err: unknown) => {
      console.warn(
        "[os-bridge] data request failed:",
        err instanceof Error ? err.message : String(err),
      );
      port.postMessage({ ok: false });
    })
    .finally(() => port.close());
}

export function getThemeVariables(style: CSSStyleDeclaration): ThemeVars {
  const vars: ThemeVars = {};
  for (const [shellVar, matrixVar] of Object.entries(THEME_VAR_MAP)) {
    vars[matrixVar] = style.getPropertyValue(shellVar).trim();
  }
  for (const [sourceVar, aliasVar] of Object.entries(THEME_VAR_ALIASES)) {
    vars[aliasVar] = vars[sourceVar] ?? "";
  }
  if (style.colorScheme === "light" || style.colorScheme === "dark") {
    vars["--matrix-color-scheme"] = style.colorScheme;
  }
  return vars;
}

export function handleBridgeMessage(
  event: MessageEvent,
  handler: BridgeHandler,
  validation: BridgeMessageValidation = {},
) {
  if (validation.expectedSource && event.source !== validation.expectedSource) return;
  if (validation.expectedOrigins && !validation.expectedOrigins.has(event.origin)) return;
  const data = event.data;
  if (!data || typeof data !== "object" || typeof data.type !== "string") return;
  if (!data.type.startsWith("os:")) return;

  const msg = data as BridgeMessage;
  if (validation.expectedApp && msg.app !== validation.expectedApp) return;

  switch (msg.type) {
    case "os:generate":
      handler.sendToKernel(`[App: ${msg.app}] ${msg.payload.context}`);
      break;

    case "os:navigate": {
      const ctx = msg.payload.context
        ? `: ${msg.payload.context}`
        : "";
      handler.sendToKernel(
        `[App: ${msg.app}] Navigate to ${msg.payload.route}${ctx}`,
      );
      break;
    }

    case "os:read-data":
      replyToDataRequest(event, () =>
        handler.fetchData("read", msg.app, msg.payload.key, undefined),
      );
      break;

    case "os:write-data":
      replyToDataRequest(event, () =>
        handler.fetchData("write", msg.app, msg.payload.key, msg.payload.value),
      );
      break;

    case "os:open-app":
      if (handler.openApp && msg.payload.name && msg.payload.path) {
        // Strip /files/ prefix — internal app paths are relative (e.g.
        // "apps/games/2048/index.html"). /api/apps returns absolute
        // "/files/..." URLs, which existing launchers pass through verbatim.
        const normalizedPath = msg.payload.path.replace(/^\/files\//, "");
        handler.openApp(msg.payload.name, normalizedPath);
      }
      break;
  }
}

function buildThemeStyleBlock(themeVars: ThemeVars): string {
  const entries = Object.entries(themeVars)
    .reduce<string[]>((acc, [k, v]) => {
      if (v) acc.push(`    ${k}: ${v};`);
      return acc;
    }, [])
    .join("\n");
  if (!entries) return "";
  return `:root {\n${entries}\n  }`;
}

export function withCredentialedAssets(html: string): string {
  const credentialScript = (tag: string) => {
    if (!/\bsrc\s*=/i.test(tag)) return tag;
    return /\bcrossorigin\b/i.test(tag)
      ? tag.replace(/\bcrossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i, 'crossorigin="use-credentials"')
      : tag.replace(/>$/, ' crossorigin="use-credentials">');
  };
  const credentialStylesheet = (tag: string) => {
    if (!/\bhref\s*=/i.test(tag) || !/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet)/i.test(tag)) return tag;
    return /\bcrossorigin\b/i.test(tag)
      ? tag.replace(/\bcrossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i, 'crossorigin="use-credentials"')
      : tag.replace(/>$/, ' crossorigin="use-credentials">');
  };

  return html
    .replace(/<script\b[^>]*>/gi, credentialScript)
    .replace(/<link\b[^>]*>/gi, credentialStylesheet);
}

const DEFAULT_DESIGN_ID = "flat";
const DESIGN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Clamp the active shell design id before embedding it in the injected bridge
 * script and theme CSS. Unknown or unsafe ids fall back to the flat design.
 */
function sanitizeDesignId(design: string | undefined): string {
  return design && DESIGN_ID_PATTERN.test(design) ? design : DEFAULT_DESIGN_ID;
}

export function buildBridgeScript(
  appName: string,
  themeVars?: ThemeVars,
  design?: string,
  participant?: CollaborationParticipant | null,
  features: unknown = readBridgeFeatures(),
  studio?: AppBridgeStudioTheme | null,
): string {
  const featuresJson = JSON.stringify(sanitizeBridgeFeatures(features));
  const inventoryIdentity = appName.replace(/^apps\//, "");
  const useOwnerInventory = isAppGalleryInventoryIdentity(inventoryIdentity);
  const designId = sanitizeDesignId(design);
  const themeJson = JSON.stringify(themeVars ?? {});
  const contextualParticipant = CollaborativeAppParticipantSchema.safeParse(participant);
  const basicParticipant = CollaborationParticipantSchema.safeParse(participant);
  const safeParticipant = contextualParticipant.success ? contextualParticipant.data : basicParticipant.success ? basicParticipant.data : null;
  const participantJson = JSON.stringify(safeParticipant).replaceAll("<", "\\u003c");
  const initialCss = themeVars
    ? buildThemeStyleBlock({ ...themeVars, "--matrix-design": designId })
    : "";
  const studioTheme = studio?.theme;
  const studioJson = JSON.stringify(studioTheme === "light" || studioTheme === "dark" ? { theme: studioTheme } : null);

  return `
(function() {
  var app = ${JSON.stringify(appName)};
  var currentTheme = ${themeJson};
  var currentDesign = ${JSON.stringify(designId)};
  var currentFeatures = Object.freeze(${featuresJson});
  var storedValuePrefix = ${JSON.stringify(APP_BRIDGE_STORED_VALUE_PREFIX)};

  var pendingFetches = [];
  window.addEventListener("pagehide", function() { pendingFetches.slice().forEach(function(cancel) { cancel(); }); post("os:bridge-dispose", {}); });

  function encodeStoredValue(value) {
    var envelope = value === undefined ? { undefined: true } : { value: value };
    return storedValuePrefix + JSON.stringify(envelope);
  }

  function decodeStoredValue(stored) {
    if (typeof stored !== "string" || stored.indexOf(storedValuePrefix) !== 0) return stored;
    try {
      var envelope = JSON.parse(stored.slice(storedValuePrefix.length));
      if (!envelope || typeof envelope !== "object") return stored;
      if (envelope.undefined === true) return undefined;
      if (Object.prototype.hasOwnProperty.call(envelope, "value")) return envelope.value;
    } catch (err) {
      // Preserve malformed and legacy strings instead of guessing their type.
      console.warn("[MatrixOS bridge] stored value envelope could not be decoded");
    }
    return stored;
  }

  // Tag the document with the active shell design system so app CSS can adapt
  // via :root[data-matrix-design="<id>"] selectors.
  document.documentElement.dataset.matrixDesign = currentDesign;

	  function post(type, payload) {
	    window.parent.postMessage({ type: type, app: app, payload: payload }, "*");
	  }

	  function employeeMailRows(data, field) {
      if (data && Array.isArray(data[field])) return data[field];
      var failure = new Error("Mailbox unavailable");
      failure.status = 400;
      throw failure;
    }

    function parentFetch(url, init, timeoutMs) {
	    return new Promise(function(resolve, reject) {
        var dataLimit = url === "/api/bridge/query" ? ${MAX_APP_DATABASE_REQUEST_BYTES} : url === "/api/bridge/data" ? ${MAX_APP_KV_REQUEST_BYTES} : url === ${JSON.stringify(APP_FILES_BRIDGE_PATH)} ? ${MAX_APP_FILE_REQUEST_BYTES} : url === ${JSON.stringify(OFFICE_HOME_BRIDGE_PATH)} ? ${MAX_OFFICE_HOME_REQUEST_BYTES} : 0;
        var frame = JSON.stringify({url:url, init:init || {}});
	      if (pendingFetches.length >= 32 || (dataLimit
          ? !init || typeof init.body !== "string" || utf8Bytes(init.body) > dataLimit || utf8Bytes(frame) > dataLimit * 2 + ${MAX_APP_CAPABILITY_BYTES}
          : utf8Bytes(frame) > ${MAX_APP_CAPABILITY_BYTES})) {
          reject(new Error("MatrixOS bridge request unavailable")); return;
        }
        var channel = new MessageChannel();
        var cancel = function() { clearTimeout(timer); channel.port1.close(); var idx = pendingFetches.indexOf(cancel); if (idx >= 0) pendingFetches.splice(idx, 1); reject(new Error("MatrixOS bridge request unavailable")); };
        pendingFetches.push(cancel);
	      var timer = setTimeout(function() {
	        cancel();
	      }, timeoutMs || 10000);
	      channel.port1.onmessage = function(e) {
	        clearTimeout(timer);
        var idx = pendingFetches.indexOf(cancel); if (idx >= 0) pendingFetches.splice(idx, 1);
	        channel.port1.close();
	        if (e.data && e.data.ok) {
	          resolve({
	            json: function() { return Promise.resolve(e.data.body); }
	          });
	        } else {
          var failure = new Error("MatrixOS bridge fetch failed");
          if (e.data && typeof e.data.status === "number") failure.status = e.data.status;
	          reject(failure);
	        }
	      };
	      window.parent.postMessage(
	        { type: "os:bridge-fetch", app: app, payload: { url: url, init: init || {} } },
	        "*",
	        [channel.port2]
	      );
	    });
	  }

  function collaborationRequest(payload) {
    return new Promise(function(resolve, reject) {
      var frame;
      try { frame = JSON.stringify(payload); } catch (err) {
        console.warn("[MatrixOS bridge] collaboration payload serialization failed", err instanceof Error ? err.name : "UnknownError");
        reject(new Error("Collaboration unavailable")); return;
      }
      if (pendingFetches.length >= 32 || utf8Bytes(frame) > ${MAX_APP_DATABASE_REQUEST_BYTES}) {
        reject(new Error("Collaboration unavailable")); return;
      }
      var channel = new MessageChannel();
      var cancel = function() {
        clearTimeout(timer);
        channel.port1.close();
        var idx = pendingFetches.indexOf(cancel);
        if (idx >= 0) pendingFetches.splice(idx, 1);
        reject(new Error("Collaboration unavailable"));
      };
      pendingFetches.push(cancel);
      // The owner direct path can spend several 10s budgets on ticket, session, and retry requests.
      // Allow 5s beyond the 70s shared-app request budget for the parent reply to reach this iframe.
      var timer = setTimeout(cancel, 75000);
      channel.port1.onmessage = function(e) {
        clearTimeout(timer);
        var idx = pendingFetches.indexOf(cancel);
        if (idx >= 0) pendingFetches.splice(idx, 1);
        channel.port1.close();
        if (e.data && e.data.ok) resolve(e.data.value);
        else reject(new Error("Collaboration unavailable"));
      };
      window.parent.postMessage(
        { type: "os:collaboration-request", app: app, payload: payload },
        "*",
        [channel.port2]
      );
    });
  }

  function utf8Bytes(value) {
    return encodeURIComponent(value).replace(/%[A-F0-9]{2}/gi, "x").length;
  }

  function applyStudioTheme(studio) {
    var markers = document.documentElement.dataset;
    if (studio === null) {
      delete markers.studioV2;
      delete markers.studioTheme;
    } else if (studio && (studio.theme === "light" || studio.theme === "dark")) {
      markers.studioV2 = "";
      markers.studioTheme = studio.theme;
    }
  }

  applyStudioTheme(${studioJson});

  // Inject theme style tag
  var themeStyle = document.createElement("style");
  themeStyle.id = "matrix-os-theme";
  themeStyle.textContent = ${JSON.stringify(initialCss)};
  document.head.appendChild(themeStyle);

  var dataChangeCallbacks = [];
  var collaborationChangeCallbacks = [];

  function notifyCollaborationChange() {
    for (var i = 0; i < collaborationChangeCallbacks.length; i++) {
      try { collaborationChangeCallbacks[i](); } catch (err) {
        console.warn("[MatrixOS bridge] collaboration listener failed", err instanceof Error ? err.name : "UnknownError");
      }
    }
  }

  // Participant context is display metadata. All operations still authorize at
  // the owner home; accepting a context update never grants app data access.
  function normalizeCollaborationParticipant(value) {
    if (value === null) return null;
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.actorId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.actorId)
      || typeof value.displayName !== "string" || value.displayName.length < 1
      || value.displayName.length > 120) return undefined;
    var next = { actorId: value.actorId, displayName: value.displayName };
    if (typeof value.organizationId === "string" && /^org_[A-Za-z0-9_-]{1,124}$/.test(value.organizationId)
      && typeof value.scopeId === "string" && /^[a-f0-9-]{36}$/i.test(value.scopeId)
      && typeof value.shareRevision === "string" && /^[0-9]{1,20}$/.test(value.shareRevision)
      && typeof value.buildId === "string" && /^[a-f0-9]{64}$/.test(value.buildId)) {
      next.organizationId = value.organizationId;
      next.scopeId = value.scopeId;
      next.shareRevision = value.shareRevision;
      next.buildId = value.buildId;
    }
    return Object.freeze(next);
  }

  // Listen for dynamic theme updates and data change notifications
  window.addEventListener("message", function(e) {
    if (!e.data || !e.data.type) return;

    if (e.data.type === "os:collaboration-context" && e.source === parent && window.MatrixOS) {
      var nextParticipant = normalizeCollaborationParticipant(e.data.participant);
      if (nextParticipant !== undefined) {
        window.MatrixOS.collaboration.participant = nextParticipant;
        notifyCollaborationChange();
      }
    }

    if (e.data.type === "os:theme-update" && e.source === window.parent && e.data.payload) {
      currentTheme = e.data.payload;
      applyStudioTheme(e.data.studio);
      if (typeof e.data.design === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(e.data.design)) {
        currentDesign = e.data.design;
      }
      var css = ":root {\\n";
      for (var k in currentTheme) {
        if (currentTheme[k]) css += "    " + k + ": " + currentTheme[k] + ";\\n";
      }
      css += "    --matrix-design: " + currentDesign + ";\\n";
      css += "  }";
      themeStyle.textContent = css;
      document.documentElement.dataset.matrixDesign = currentDesign;
      if (window.MatrixOS) {
        window.MatrixOS.theme = currentTheme;
        window.MatrixOS.design = currentDesign;
      }
    }

    if (e.data.type === "os:data-change" && e.data.payload) {
      var changeKey = e.data.payload.key;
      for (var i = 0; i < dataChangeCallbacks.length; i++) {
        try { dataChangeCallbacks[i](changeKey, e.data.payload.app); } catch(err) {}
      }
      notifyCollaborationChange();
    }

    if (e.data.type === "os:collaboration-change") notifyCollaborationChange();
  });

  window.MatrixOS = {
    generate: function(context) {
      post("os:generate", { context: context });
    },

    navigate: function(route, context) {
      var payload = { route: route };
      if (context) payload.context = context;
      post("os:navigate", payload);
    },

    readData: function(key) {
      return new Promise(function(resolve, reject) {
        var channel = new MessageChannel();
        channel.port1.onmessage = function(e) {
          channel.port1.close();
          if (e.data && e.data.ok) resolve(decodeStoredValue(e.data.value));
          else reject(new Error("MatrixOS bridge data request failed"));
        };
        window.parent.postMessage(
          { type: "os:read-data", app: app, payload: { key: key } },
          "*",
          [channel.port2]
        );
      });
    },

    writeData: function(key, value) {
      return new Promise(function(resolve, reject) {
        var stored = encodeStoredValue(value);
        if (utf8Bytes(JSON.stringify({action:"write", app:app, key:key, value:stored})) > ${MAX_APP_KV_REQUEST_BYTES}) {
          reject(new Error("MatrixOS bridge data request failed")); return;
        }
        var channel = new MessageChannel();
        channel.port1.onmessage = function(e) {
          channel.port1.close();
          if (e.data && e.data.ok) resolve();
          else reject(new Error("MatrixOS bridge data request failed"));
        };
        window.parent.postMessage(
          {
            type: "os:write-data",
            app: app,
            payload: {
              key: key,
              value: stored
            }
          },
          "*",
          [channel.port2]
        );
      });
    },

    openApp: function(name, path) {
      post("os:open-app", { name: name, path: path });
    },

    onDataChange: function(callback) {
      dataChangeCallbacks.push(callback);
      return function() {
        var idx = dataChangeCallbacks.indexOf(callback);
        if (idx >= 0) dataChangeCallbacks.splice(idx, 1);
      };
    },

    theme: currentTheme,

    design: currentDesign,

    features: currentFeatures,

    app: { name: app },

    files: ${buildFilesBridgeSource()},

    officeHome: ${buildOfficeHomeBridgeSource()},

    collaboration: {
      participant: ${participantJson === "null" ? "null" : `Object.freeze(${participantJson})`},
      query: function(action) {
        return collaborationRequest({ kind: "query", action: action });
      },
      mutate: function(action, expectedRevision) {
        if (typeof expectedRevision !== "string" || !/^(?:0|[1-9][0-9]{0,18})$/.test(expectedRevision)) {
          return Promise.reject(new Error("Collaboration unavailable"));
        }
        return collaborationRequest({ kind: "mutate", action: action, expectedRevision: expectedRevision });
      },
      retryMutation: function() {
        return collaborationRequest({ kind: "retry_mutation" });
      },
      onChange: function(callback) {
        if (typeof callback !== "function" || collaborationChangeCallbacks.length >= 32) {
          throw new Error("Collaboration unavailable");
        }
        collaborationChangeCallbacks.push(callback);
        return function() {
          var idx = collaborationChangeCallbacks.indexOf(callback);
          if (idx >= 0) collaborationChangeCallbacks.splice(idx, 1);
        };
      }
    },

    ai: {
      routes: function() {
        return parentFetch("/api/bridge/ai/routes", {}, 35000).then(function(r) { return r.json(); })
          .catch(function() { throw new Error("App AI is unavailable"); });
      },
      generate: function(input) {
        return parentFetch("/api/bridge/ai", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input)
        }, 35000).then(function(r) { return r.json(); })
          .catch(function() { throw new Error("App AI is unavailable"); });
      }
    },

    capabilities: function() {
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "capabilities" }) }, 35000).then(function(r) { return r.json(); });
    },

    integrations: function() {
      if (${useOwnerInventory}) {
	      return parentFetch("/api/integrations", {}, 10000)
	        .then(function(r) { return r.json(); })
	        .then(function(d) {
          if (!Array.isArray(d) || d.length > 2000) throw new Error("Connection inventory unavailable");
          return d;
        });
      }
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "integrations.list" }) }, 35000)
        .then(function(r) { return r.json(); }).then(function(d) { return d.services || []; });
    },

    employeeMailboxes: function() {
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "employeeMail.list" }) }, 35000)
        .then(function(r) { return r.json(); }).then(function(d) { return employeeMailRows(d, "mailboxes"); });
    },
    employeeInbox: function(rabbitId, revision) {
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "employeeMail.inbox", rabbitId: rabbitId, revision: revision }) }, 35000)
        .then(function(r) { return r.json(); }).then(function(d) { return employeeMailRows(d, "messages"); });
    },

    describeService: function(service) {
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "integrations.describe", service: service }) }, 35000).then(function(r) { return r.json(); });
    },

    service: function(service, action, params, label) {
      return parentFetch("/api/bridge/capabilities", { method: "POST", body: JSON.stringify({ kind: "integrations.call", service: service, action: action, params: params || {}, label: label }) }, 35000).then(function(r) { return r.json(); });
    },

	    gatewayFetch: function(url, init, timeoutMs) {
	      return parentFetch(url, init || {}, timeoutMs || 10000).then(function(r) { return r.json(); });
	    },

	    proxyFetch: function(url) {
	      return parentFetch("/api/bridge/proxy?url=" + encodeURIComponent(url), {}, 12000)
	        .then(function(r) { return r.json(); })
	        .then(function(d) {
	          if (d && d.data !== undefined) return d.data;
	          throw new Error(d && d.error ? d.error : "proxy request failed");
	        });
	    },

	    db: {
	      find: function(table, opts) {
        var body = { app: app, action: "find", table: table };
        if (opts) {
          if (opts.where) body.filter = opts.where;
          if (opts.orderBy) body.orderBy = opts.orderBy;
          if (opts.limit) body.limit = opts.limit;
          if (opts.offset) body.offset = opts.offset;
        }
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify(body)
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      findOne: function(table, id) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "findOne", table: table, id: id })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      insert: function(table, data) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "insert", table: table, data: data })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      bulkInsert: function(table, rows) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "bulkInsert", table: table, rows: rows })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      appInfo: function() {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "appInfo" })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      update: function(table, id, data) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "update", table: table, id: id, data: data })
	        }, 10000).then(function(r) { return r.json(); });
	      },

      compareAndSwap: function(table, id, expectedPayload, data) {
        return parentFetch("/api/bridge/query", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ app: app, action: "compareAndSwap", table: table, id: id, expectedPayload: expectedPayload, data: data })
        }, 10000).then(function(r) { return r.json(); });
      },

	      bulkUpdate: function(table, updates) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "bulkUpdate", table: table, updates: updates })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      delete: function(table, id) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "delete", table: table, id: id })
	        }, 10000).then(function(r) { return r.json(); });
	      },

	      count: function(table, filter) {
	        return parentFetch("/api/bridge/query", {
	          method: "POST",
	          headers: { "Content-Type": "application/json" },
	          body: JSON.stringify({ app: app, action: "count", table: table, filter: filter })
	        }, 10000).then(function(r) { return r.json(); }).then(function(d) { return d.count; });
	      },

      onChange: function(table, callback) {
        var wrappedCb = function(key, changedApp) {
          if (key === table && changedApp === app) callback({ table: table });
        };
        dataChangeCallbacks.push(wrappedCb);
        return function() {
          var idx = dataChangeCallbacks.indexOf(wrappedCb);
          if (idx >= 0) dataChangeCallbacks.splice(idx, 1);
        };
      }
    }
  };
  if (app === "brain-people" || app === "chores") {
    function personalWrite(action, input) {
      if (window.MatrixOS.collaboration.participant) return Promise.reject(new Error("Personal writes unavailable"));
      var body = Object.assign({}, input, { app: app, action: action });
      return parentFetch("/api/bridge/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }).then(function(reply) { return reply.json(); });
    }
    window.MatrixOS.db.personalWritesAvailable = function() {
      return personalWrite("personalWritesAvailable").then(function(result) {
        return Boolean(result && result.available === true);
      }, function() { return false; });
    };
    if (app === "brain-people") {
      window.MatrixOS.db.mergePeople = function(input) { return personalWrite("mergePeople", input); };
    } else {
      window.MatrixOS.db.acceptChoreSwap = function(input) { return personalWrite("acceptChoreSwap", input); };
    }
  }
})();
`;
}
