import { createNativeAppAiRequester } from "./native-app-ai";
import { createNativeAppAiRoutesRequester, createNativeAppCapabilityRequester, type NativeAppRequesterOptions } from "./native-app-capabilities";
import { createNativeAppFilesRequester, type NativeAppFilesRequester } from "./native-app-files";
import { createNativeAppDataRequester, type NativeAppDataRequester } from "./native-app-data";
import { createNativeAppDataChangeStream, type NativeAppDataChangeStream } from "./native-app-data-changes";

/**
 * The gateway requesters that carry the owner's credentials for a native app:
 * capabilities, AI routes, AI calls, the app file bridge (files and open
 * requests), the key-value bridge (`readData`/`writeData`) and its gateway
 * change subscription (`onDataChange`). The main
 * process spreads these into `NativeAppBridge` so neither bridge can be left
 * out when the capability bridge is wired.
 */
export function createNativeAppOwnerRequesters(options: NativeAppRequesterOptions): {
  capabilityRequest: ReturnType<typeof createNativeAppCapabilityRequester>;
  aiRoutesRequest: ReturnType<typeof createNativeAppAiRoutesRequester>;
  aiRequest: ReturnType<typeof createNativeAppAiRequester>;
  filesRequest: NativeAppFilesRequester;
  dataRequest: NativeAppDataRequester;
  dataChanges: NativeAppDataChangeStream;
} {
  return {
    capabilityRequest: createNativeAppCapabilityRequester(options),
    aiRoutesRequest: createNativeAppAiRoutesRequester(options),
    aiRequest: createNativeAppAiRequester(options),
    filesRequest: createNativeAppFilesRequester(options),
    dataRequest: createNativeAppDataRequester(options),
    dataChanges: createNativeAppDataChangeStream(options),
  };
}
