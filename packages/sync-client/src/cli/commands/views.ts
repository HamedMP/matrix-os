import { defineCommand } from "citty";
import { createMatrixClient } from "@matrix-os/client";
import { formatCliSuccess } from "../output.js";
import { resolveCliProfile } from "../profiles.js";
import { requireCliAuthToken } from "../auth-state.js";
import { reportApiFailure } from "./api.js";

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  gateway: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

async function gatewayClient(args: Record<string, unknown>) {
  const profile = await resolveCliProfile(args);
  const token = await requireCliAuthToken(profile);
  return createMatrixClient({ platformUrl: profile.platformUrl, gatewayUrl: profile.gatewayUrl, auth: { kind: "bearer", token } });
}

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
            const flags = [view.isDefault ? "default" : null, view.enabled ? null : "disabled", view.state !== "ready" && view.enabled ? view.state : null].filter(Boolean).join(", ");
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
  },
});
