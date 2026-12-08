import { defineCommand } from "citty";
import { formatCliSuccess } from "../output.js";
import { cliApiClient, computerArg } from "../api-client.js";
import { reportApiFailure } from "./api.js";

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  gateway: { type: "string", required: false },
  computer: computerArg,
  json: { type: "boolean", required: false, default: false },
} as const;

const gatewayClient = (args: Record<string, unknown>) => cliApiClient(args, { gateway: true });

const toggle = (enabled: boolean) => defineCommand({
  meta: { name: enabled ? "enable" : "disable", description: `${enabled ? "Enable" : "Disable"} a view` },
  args: { ...profileArgs, view: { type: "positional", required: true, description: "View id, for example view:matrix.win11" } },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const client = await gatewayClient(args);
      const result = enabled ? await client.views.enable({ view: String(args.view) }) : await client.views.disable({ view: String(args.view) });
      console.log(json ? formatCliSuccess(result) : `${result.view} ${result.enabled ? "enabled" : "disabled"}`);
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

/**
 * `matrix views install <git-url>`: shows what the view gets, and installs only with --yes. Scopes are
 * off unless named (--scopes a,b) or all taken (--all-scopes); risky ones still ask in Matrix at first use.
 */
const install = defineCommand({
  meta: { name: "install", description: "Install a prebuilt view from a Git URL (github.com, gitlab.com, codeberg.org, bitbucket.org)" },
  args: {
    ...profileArgs,
    git: { type: "positional", required: true, description: "https Git URL, for example https://github.com/acme/agents-first" },
    ref: { type: "string", required: false, description: "Branch or tag" },
    scopes: { type: "string", required: false, description: "Comma-separated permissions to grant (default: none)" },
    "all-scopes": { type: "boolean", required: false, default: false, description: "Grant every permission the view asks for" },
    yes: { type: "boolean", required: false, default: false, description: "Install after showing the preview" },
  },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const client = await gatewayClient(args);
      // A Git check can take up to the server's 55 s preview deadline.
      const preview = await client.views.install.preview({ source: { git: String(args.git), ...(args.ref ? { ref: String(args.ref) } : {}) } }, { timeoutMs: 58_000 });
      const asked = preview.permissions.map((permission) => permission.scope);
      // Without flags: none for a fresh install; for an update, exactly what the installed version had (new ones stay off).
      const kept = preview.update ? preview.permissions.filter((permission) => permission.granted === true).map((permission) => permission.scope) : [];
      const scopes = args["all-scopes"] === true ? asked
        : typeof args.scopes === "string" && args.scopes.trim() ? args.scopes.split(",").map((scope) => scope.trim()).filter(Boolean) : kept;
      if (args.yes !== true) {
        if (json) { console.log(formatCliSuccess({ preview, installed: false })); return; }
        console.log(`${preview.title} ${preview.version} by ${preview.publisher} (commit ${preview.sha.slice(0, 12)})${preview.update ? `, updates v${preview.update.fromVersion}` : ""}`);
        for (const view of preview.views) console.log(`  view  ${view.id}  ${view.title}`);
        for (const permission of preview.permissions) console.log(`  asks  ${permission.scope.padEnd(20)} ${permission.title}${preview.update && permission.granted !== true ? "  NEW" : ""}${permission.risky ? "  (asks you again at first use)" : ""}`);
        console.log(`Not installed. Run again with --yes, and --scopes <list> or --all-scopes to grant permissions.`);
        return;
      }
      const result = await client.views.install.commit({ previewId: preview.previewId, scopes });
      console.log(json ? formatCliSuccess(result) : `${preview.update ? "Updated" : "Installed"} ${result.views.join(", ")} with ${result.scopes.length ? result.scopes.join(", ") : "no permissions"}`);
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

const uninstall = defineCommand({
  meta: { name: "uninstall", description: "Uninstall a view installed from Git (Undo works for 10 minutes)" },
  args: { ...profileArgs, view: { type: "positional", required: true, description: "View id, for example view:agents-first.main" } },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const result = await (await gatewayClient(args)).views.uninstall({ view: String(args.view) });
      console.log(json ? formatCliSuccess(result) : `Uninstalled ${result.view}. Undo within 10 minutes: matrix views undo ${result.undo.token}`);
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

const undo = defineCommand({
  meta: { name: "undo", description: "Bring back a view you just uninstalled" },
  args: { ...profileArgs, token: { type: "positional", required: true, description: "The vun_… token uninstall printed" } },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const result = await (await gatewayClient(args)).views.restore({ token: String(args.token) });
      console.log(json ? formatCliSuccess(result) : `Restored ${result.app}`);
    } catch (error: unknown) {
      reportApiFailure(error, json);
    }
  },
});

export const viewsCommand = defineCommand({
  meta: { name: "views", description: "List and manage Matrix views (Studio, Canvas, Desktop, skins, installed views)" },
  subCommands: {
    ls: defineCommand({
      meta: { name: "ls", description: "List views" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const list = await (await gatewayClient(args)).views.list();
          if (json) {
            console.log(formatCliSuccess(list));
            return;
          }
          for (const view of list.items) {
            // Codex P3: a killed or crashed view says so (killed views are also disabled), with the reason.
            const state = view.state === "killed" ? `killed${view.killReason ? `: ${view.killReason}` : ""}`
              : view.state === "crashed" ? "crashed" : !view.enabled ? "disabled" : view.state !== "ready" ? view.state : null;
            const flags = [view.isDefault ? "default" : null, state].filter(Boolean).join(", ");
            console.log(`${view.id.padEnd(32)} ${view.tier.padEnd(12)} ${view.title}${flags ? `  (${flags})` : ""}`);
          }
          for (const excluded of list.excluded) console.log(`${excluded.app.padEnd(32)} excluded: ${excluded.reason}`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    enable: toggle(true),
    disable: toggle(false),
    install,
    uninstall,
    undo,
  },
});
