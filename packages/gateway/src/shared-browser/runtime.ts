import type { SharedBrowserSupervisedPolicy } from "./approval-policy.js";
import { z } from "zod/v4";
import { createSharedBrowserBroker, type SharedBrowserBinding, type SharedBrowserDriver } from "./broker.js";
import { createSharedBrowserCdpDriver } from "./cdp-driver.js";
import { writeBrowserArtifactManifest } from "./artifact-manifest.js";
import { createPublicBrowserContextRuntime } from "./public-context-runtime.js";
import type { SharedBrowserRunLedger } from "./run-ledger.js";

const Acknowledgement=z.object({humanControlAvailable:z.boolean()}).strict();
/** Fixed owner/VPS composition. No model-supplied endpoint or owner is accepted. */
export function createSharedBrowserRuntime(options:{
  homePath:string;enabled:boolean;ownerId?:string;clerkOwnerId?:string;
  supervisedRunExpiresAt?: (identity: Pick<SharedBrowserBinding, "ownerId" | "chatId">) => number;
  driver?:SharedBrowserDriver;fetcher?:typeof fetch;authorizeAction?:SharedBrowserSupervisedPolicy["authorizeAction"];
  /** Section 84 browser-runs ledger; best-effort. */
  runLedger?:SharedBrowserRunLedger;
}) {
  if(!options.enabled || !options.ownerId || options.ownerId!==options.clerkOwnerId)return undefined;
  const publicContext = options.driver ? undefined : createPublicBrowserContextRuntime();
  const broker=createSharedBrowserBroker({ownerId:options.ownerId,authorizeAction:options.authorizeAction,runLedger:options.runLedger,
    supervisedRunExpiresAt: options.supervisedRunExpiresAt,
    driver:options.driver ?? createSharedBrowserCdpDriver({homePath:options.homePath}),
    ...(publicContext ? { publicDriver: createSharedBrowserCdpDriver({ homePath: options.homePath, publicContext }) } : {}),
    exportArtifacts:(id,artifacts)=>writeBrowserArtifactManifest(options.homePath,id,artifacts),
    async setHumanControl(enabled){
      const response=await (options.fetcher??fetch)("http://127.0.0.1:8730/automation-input",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({enabled}),
        signal:AbortSignal.timeout(5000),redirect:"error",
      });
      if(!response.ok || !response.body){await response.body?.cancel();throw new Error("Input gate unavailable");}
      const reader=response.body.getReader();const chunks:Uint8Array[]=[];let bytes=0;
      try{for(;;){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>256){await reader.cancel();throw new Error("Input gate unavailable");}chunks.push(value);}}
      finally{reader.releaseLock();}
      const result=Acknowledgement.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if(result.humanControlAvailable!==enabled)throw new Error("Input gate unavailable");
    },
  });
  return{broker,async close(){try{await broker.close();}finally{await publicContext?.close();}}};
}
