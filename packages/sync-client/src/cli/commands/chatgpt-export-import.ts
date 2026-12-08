import { defineCommand } from "citty";
import { uploadChatGptExport } from "../../import/chatgpt-export-upload.js";
import { expandLocalPath } from "../file-transfer-client.js";
import { requireCliAuthToken } from "../auth-state.js";
import { resolveCliProfile } from "../profiles.js";
import { formatCliError, formatCliSuccess } from "../output.js";

/** `matrix chats import chatgpt <export.zip>` (spec 2793 R-IMP-4): read on your Main computer, never stored by Matrix. */
export const chatgptExportImportCommand = defineCommand({
  meta: { name: "chatgpt", description: "Import a ChatGPT export (.zip) into private Chats on your Main computer" },
  args: {
    file: { type: "positional", required: true, description: "The .zip from ChatGPT Settings > Data controls > Export data" },
    profile: { type: "string", required: false }, dev: { type: "boolean", default: false }, gateway: { type: "string", required: false },
    token: { type: "string", required: false }, json: { type: "boolean", default: false },
  },
  run: async ({ args }) => {
    const json = args.json === true;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const profile = await resolveCliProfile(args);
      const token = await requireCliAuthToken(profile);
      const result = await uploadChatGptExport({
        path: expandLocalPath(String(args.file)), gatewayUrl: profile.gatewayUrl, token, signal: controller.signal,
        onProgress: (progress) => {
          if (json) return;
          console.error(progress.phase === "uploading" ? `Uploading: ${progress.sentBytes}/${progress.totalBytes} bytes` : `Importing: ${progress.imported} chats`);
        },
      });
      if (result.state !== "done") throw new Error(result.errorCode ?? result.state);
      console.log(json ? formatCliSuccess({ ...result }) : `Imported ${result.imported} chats (${result.deduplicated} already imported, ${result.failed} failed).`);
    } catch (error: unknown) {
      const code = error instanceof Error ? error.message : "unavailable";
      console.error(json ? formatCliError(code, "ChatGPT import failed") : `ChatGPT import failed: ${code}`);
      process.exitCode = 1;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  },
});
