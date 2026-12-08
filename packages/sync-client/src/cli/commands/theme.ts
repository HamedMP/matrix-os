import { defineCommand } from "citty";
import { createMatrixClient, MatrixClientError } from "@matrix-os/client";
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

export const themeCommand = defineCommand({
  meta: { name: "theme", description: "List, show and apply Matrix themes" },
  subCommands: {
    ls: defineCommand({
      meta: { name: "ls", description: "List themes, including files in ~/system/themes" },
      args: { ...profileArgs, has: { type: "string", required: false, description: "chrome | terminal | editor" } },
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const has = args.has === "chrome" || args.has === "terminal" || args.has === "editor" ? args.has : undefined;
          if (args.has !== undefined && !has) throw new MatrixClientError("invalid_request");
          const list = await (await gatewayClient(args)).themes.list(has ? { has } : {});
          if (json) {
            console.log(formatCliSuccess(list));
            return;
          }
          for (const theme of list.items) {
            const note = theme.status === "rejected"
              ? `  rejected: ${theme.rejection?.pair ? `${theme.rejection.pair} ${theme.rejection.ratio}:1` : theme.rejection?.reason}` : "";
            console.log(`${theme.id.padEnd(28)} ${theme.source.padEnd(8)} ${theme.name}${note}`);
          }
          if (list.skipped > 0) console.log(`skipped: too many themes (${list.skipped})`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    show: defineCommand({
      meta: { name: "show", description: "Show the applied theme, mode and accent" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const active = await (await gatewayClient(args)).themes.active();
          console.log(json ? formatCliSuccess(active) : `${active.themeId} · ${active.mode}${active.accent ? ` · accent ${active.accent}` : ""}${active.fellBack ? " (theme file missing, showing Matrix)" : ""}`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    set: defineCommand({
      meta: { name: "set", description: "Apply a theme and/or mode and accent" },
      args: {
        ...profileArgs,
        theme: { type: "positional", required: false, description: "Theme id, for example paper or file:sunset" },
        mode: { type: "string", required: false, description: "light | dark | system" },
        accent: { type: "string", required: false, description: "Hex colour, or 'none'" },
      },
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const mode = args.mode === "light" || args.mode === "dark" || args.mode === "system" ? args.mode : undefined;
          if ((args.mode !== undefined && !mode) || (args.theme === undefined && mode === undefined && args.accent === undefined)) {
            throw new MatrixClientError("invalid_request");
          }
          const client = await gatewayClient(args);
          const current = await client.themes.active();
          const result = await client.themes.apply({
            baseRevision: current.revision,
            ...(typeof args.theme === "string" ? { themeId: args.theme } : {}),
            ...(mode ? { mode } : {}),
            ...(typeof args.accent === "string" ? { accent: args.accent === "none" ? null : args.accent } : {}),
          });
          console.log(json ? formatCliSuccess(result) : `${result.themeId} · ${result.mode}${result.accent ? ` · accent ${result.accent}` : ""}`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
  },
});
