import { defineCommand } from "citty";
import { MatrixClientError } from "@matrix-os/client";
import { TOKEN_SCOPE_BUNDLES, type TokenBundle } from "@matrix-os/contracts/public-api";
import { formatCliSuccess } from "../output.js";
import { cliApiClient } from "../api-client.js";
import { reportApiFailure } from "./api.js";

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  platform: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

export const tokensCommand = defineCommand({
  meta: { name: "tokens", description: "Create, list and revoke scoped access tokens for outside agents" },
  subCommands: {
    ls: defineCommand({
      meta: { name: "ls", description: "List your access tokens" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const items = await (await cliApiClient(args, { session: true })).tokens.list();
          if (json) return void console.log(formatCliSuccess({ items }));
          if (items.length === 0) return void console.log("No tokens yet. Create one with `matrix tokens create <name>`.");
          for (const token of items) {
            const expired = Date.parse(token.expiresAt) <= Date.now();
            console.log(`${token.id}  ${token.name.padEnd(28)} ${token.bundle.padEnd(16)} ${token.computers?.join(",") ?? "all"}  ${expired ? `expired ${token.expiresAt.slice(0, 10)}` : `expires ${token.expiresAt.slice(0, 10)}`}`);
          }
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    create: defineCommand({
      meta: { name: "create", description: "Create a token; the secret is printed once" },
      args: {
        ...profileArgs,
        name: { type: "positional", required: true, description: "A name you will recognise, for example 'Claude Code on this computer'" },
        bundle: { type: "string", required: false, default: "read_only", description: Object.keys(TOKEN_SCOPE_BUNDLES).join(" | ") },
        computer: { type: "string", required: false, description: "Runtime slots, comma separated, or 'all' (default: primary)" },
        days: { type: "string", required: false, default: "30", description: "Days until it expires (1-365)" },
      },
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          if (!Object.hasOwn(TOKEN_SCOPE_BUNDLES, String(args.bundle))) throw new MatrixClientError("invalid_request");
          const days = Number(args.days);
          const computer = typeof args.computer === "string" ? args.computer : "primary";
          const created = await (await cliApiClient(args, { session: true })).tokens.create({
            name: String(args.name), bundle: args.bundle as TokenBundle, expiresInDays: days,
            computers: computer === "all" ? "all" : computer.split(",").map((slot) => slot.trim()).filter(Boolean),
          });
          if (json) return void console.log(formatCliSuccess(created));
          console.log(`Created ${created.token.id} (${created.token.name}). Copy the token now; it is shown once:\n\n  ${created.secret}\n`);
          console.log("Use it with: MATRIX_TOKEN=<token> matrix mcp");
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    revoke: defineCommand({
      meta: { name: "revoke", description: "Revoke a token now" },
      args: { ...profileArgs, id: { type: "positional", required: true, description: "Token id (tok_…)" } },
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          await (await cliApiClient(args, { session: true })).tokens.revoke(String(args.id));
          console.log(json ? formatCliSuccess({ id: args.id, revoked: true }) : `Revoked ${args.id}`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
  },
});
