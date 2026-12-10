import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import { parseArgs } from "node:util";
import { defineCommand } from "citty";
import { formatCliError } from "../output.js";

const options = {
  pair: { type: "string", description: "Use a pairing code from Studio" },
  qr: { type: "boolean", description: "Show the pairing link as a QR code" },
  tailscale: { type: "boolean", description: "Request Tailscale transport for this node" },
  json: { type: "boolean", description: "Print native pairing events as newline-delimited JSON" },
} as const;

export const joinCommand = defineCommand({
  meta: { name: "join", description: "Pair the installed matrix-node on this computer with Studio" },
  args: options,
  run({ args, rawArgs }) {
    // Citty accepts unknown options. A remote target or an installer flag must
    // never fall through to a local pairing attempt.
    try {
      parseArgs({ args: rawArgs, options, strict: true, allowPositionals: false });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      const message = "Invalid local pairing arguments. Run matrix join --help for supported options.";
      console.error(args.json ? formatCliError("invalid_arguments", message) : message);
      process.exitCode = 2;
      return;
    }

    // The operator needs the prompt while the native node polls for approval.
    // The node owns the expiry and validates the pairing code.
    const result = spawnSync("matrix-node", ["pair", ...rawArgs], { stdio: "inherit", windowsHide: true });
    if (result.error) {
      const missing = (result.error as NodeJS.ErrnoException).code === "ENOENT";
      const message = missing
        ? "Install matrix-node on this computer and make it available on PATH."
        : "Could not start the local matrix-node pairing command.";
      console.error(args.json ? formatCliError("node_unavailable", message) : message);
      process.exitCode = 6;
      return;
    }
    process.exitCode = result.status ?? (result.signal ? 128 + constants.signals[result.signal] : 6);
  },
});
