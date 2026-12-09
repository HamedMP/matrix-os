import { authorizeSharedBrowserAction, type SharedBrowserSupervisedPolicy } from "./approval-policy.js";
import { BrowserRunAccessDenied, type SharedBrowserRunLedger } from "./run-ledger.js";
import { classifyBrowserRisk, type RiskVerdict, type TargetFacts } from "./risk-rules.js";
import type { SharedBrowserApprovalRequest } from "./approval-policy.js";
import type { RiskyStepInput } from "../browser-runs/store.js";
import type { ScreencastFrame } from "../browser-runs/view-relay.js";
import type { CdpInputCall } from "./cdp-input.js";
import type { BrowserRiskClass } from "@matrix-os/contracts/browser-runs";

/** Actions that can change something; reads (snapshot, tabs, status) and waits are never gated. */
const GATED_ACTIONS = new Set(["navigate", "tab_new", "click", "type", "select", "download"]);
const HARNESS_LABEL = { pi: "pi", openclaw: "openclaw", hermes: "hermes", codex: "codex", claude_code: "claude" } as const;
const CURRENCY_SIGN: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };
const RISK_PHRASE: Record<BrowserRiskClass, string> = {
  credentials: "enter a password or code", sign_in: "sign in", upload: "upload a file", permission: "change a permission",
  purchase: "make a purchase", delete: "delete something", send: "send a message", submit: "submit a form",
  download: "download a file", unknown: "take an action on this page",
};
/** The server-written title and last-step phrase for the approval card ("pay $412.30", "submit a form"). */
function riskPhrase(risk: RiskVerdict): string {
  if (risk.riskClass === "purchase" && risk.amountMinor !== undefined && risk.currency) {
    return `pay ${CURRENCY_SIGN[risk.currency] ?? `${risk.currency} `}${(risk.amountMinor / 100).toFixed(2)}`;
  }
  return risk.riskClass ? RISK_PHRASE[risk.riskClass] : "continue";
}
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { SHARED_BROWSER_ACTION_DEADLINE_MS, SHARED_BROWSER_MAX_OWNED_TABS, SharedBrowserActionSchema, SharedBrowserControlSchema, type SharedBrowserAction,
  type SharedBrowserActionResult, type SharedBrowserControl, type SharedBrowserState } from "@matrix-os/contracts";

export interface SharedBrowserBinding { ownerId: string; chatId: string; runId: string; harness: "pi" | "openclaw" | "hermes" | "codex" | "claude_code" }
export type SharedBrowserDriverResult = SharedBrowserActionResult & { relatedTargetHandoff?: true };
export interface SharedBrowserDriver {
  execute(input: SharedBrowserAction, signal: AbortSignal): Promise<SharedBrowserDriverResult>;
  invalidateObservation(): void;
  detach(): Promise<void>;
  agentTabIds?(): readonly string[];
  subscribeAgentTabs?(listener: () => void): () => void;
  /** G3: the action's target facts, page origin and title at the effect boundary; facts null when unreadable. */
  describeTarget?(input: SharedBrowserAction, signal: AbortSignal): Promise<{ facts: TargetFacts | null; origin: string; page: string }>;
  /** Live view: screencast the agent's current page; returns the stop, or null without a page session. */
  screencast?(onFrame: (frame: ScreencastFrame) => void): (() => void) | null;
  /** Live view: the owner's input on the agent's current page, in order. */
  input?(calls: readonly CdpInputCall[], signal: AbortSignal): Promise<void>;
}
export class SharedBrowserError extends Error {
  constructor(readonly code: "run_unavailable" | "browser_busy" | "browser_changed" | "observe_again" | "browser_unavailable" | "approval_unavailable" | "invalid_action" | "tab_limit", readonly dispatched = false) {
    super(code === "observe_again" ? "Observe Chrome again before continuing." : code === "browser_busy" ? "Chrome is controlled by another Chat."
      : code === "browser_changed" ? "Browser control changed. Check the current Browser state before continuing."
      : code === "approval_unavailable" ? "Browser approvals are unavailable for this Chat."
      : code === "tab_limit" ? "The Browser has reached its agent tab limit. Switch to an existing tab, or ask the owner to close an unneeded tab before opening another."
      : "The browser action is unavailable.");
    this.name = "SharedBrowserError";
  }
}
/**
 * Section 84 run gate: the action did not reach the page because the owner hasn't allowed the browser, said
 * no, or the gate couldn't decide. `retryable` tells the agent whether trying the same step again can work.
 * The base code is `browser_changed`, so callers never mistake it for a stale run.
 */
export class SharedBrowserGateError extends SharedBrowserError {
  constructor(readonly gate: "queued" | "no_access" | "approval_unavailable" | "skipped" | "owner_control" | "handed_back" | "stopped" | "waiting_approval", message: string, readonly retryable: boolean) {
    super("browser_changed");
    this.message = message;
    this.name = "SharedBrowserGateError";
  }
}
class SharedBrowserInterruptedError extends SharedBrowserError {
  constructor(readonly action:"pause"|"takeover"|"stop",readonly content?:string,
    readonly receipt?:Pick<SharedBrowserActionResult,"artifact"|"collectionManifest">,
    readonly relatedTarget?: { targetId: string | undefined; exhausted: boolean }) { super("browser_changed"); }
}
type BrowserStateObserver = (state: SharedBrowserState, tabIds: readonly string[], result?: SharedBrowserActionResult) => void;
type BrowserRunPolicy = SharedBrowserSupervisedPolicy | { mode: "supervised"; authorizeAction: null };
interface Registered { policy?:BrowserRunPolicy; publicDriver?:SharedBrowserDriver; binding: SharedBrowserBinding; signal: AbortSignal; controller: AbortController; expiresAt: number; expiryTimer?: ReturnType<typeof setTimeout>; hash: Buffer; onAbort(): void; closing?:Promise<void>; collectionId:string; artifacts:NonNullable<SharedBrowserActionResult["artifact"]>[]; relatedTargetHandoffs: Set<string | undefined>; ledgerId?: Promise<string | null>; ledgerRunId?: string; ledgerTail?: Promise<void> }
const digest = (value: string) => createHash("sha256").update(value).digest();
const same = (a:SharedBrowserBinding,b:SharedBrowserBinding) => a.ownerId===b.ownerId && a.chatId===b.chatId && a.runId===b.runId && a.harness===b.harness;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function createSharedBrowserBroker(options: {
  ownerId: string; driver: SharedBrowserDriver; publicDriver?:SharedBrowserDriver; setHumanControl(enabled:boolean):Promise<void>;
  runTtlMs?: number; drainTimeoutMs?: number; now?:()=>number;
  authorizeAction?: SharedBrowserSupervisedPolicy["authorizeAction"];
  supervisedRunExpiresAt?: (identity: Pick<SharedBrowserBinding, "ownerId" | "chatId">) => number;
  exportArtifacts?(collectionId:string,artifacts:NonNullable<SharedBrowserActionResult["artifact"]>[]):Promise<string>;
  /** Section 84: records runs and steps for Chat cards and Browser runs. Best-effort; never gates an action. */
  runLedger?: SharedBrowserRunLedger;
}) {
  const runs = new Map<string,Registered>(); // <=64, signal/TTL/close eviction; no persisted authority.
  const now = options.now ?? Date.now;
  const ttl = Math.min(options.runTtlMs ?? 30*60_000,30*60_000);
  const drainMs = Math.min(options.drainTimeoutMs ?? 8000,8000);
  let active: Registered | undefined;
  let phase: SharedBrowserState["phase"]="idle", revision=0, needsObservation=true, closed=false;
  let handoff: SharedBrowserState["handoff"];
  let actionTail:Promise<void>=Promise.resolve(), running:Promise<unknown>|undefined;
  let runningControl:{controller:AbortController;action?:"pause"|"takeover"|"stop"}|undefined,queued=0;
  let controlTail:Promise<void>=Promise.resolve(), controls=0;
  let waitingResume: { row: Registered; finish(error?:SharedBrowserError):void } | undefined;
  const report=(error:unknown)=>console.warn("[shared-browser] Operation unavailable",error instanceof SharedBrowserError?error.code:"operation_failed");
  // Section 84 ledger: one ordered chain per run, off the action path; a failure is reported and dropped.
  const ledger=options.runLedger;
  const reportLedger=(error:unknown)=>console.warn("[shared-browser] Run ledger unavailable",error instanceof Error?error.name:"UnknownError");
  function ledgerRecord(row:Registered,write:(id:string,runLedger:SharedBrowserRunLedger)=>Promise<void>){
    if(!ledger || !row.ledgerId)return;
    const id=row.ledgerId;
    row.ledgerTail=(row.ledgerTail ?? Promise.resolve()).then(async()=>{const ledgerId=await id.catch(()=>null);if(ledgerId)await write(ledgerId,ledger);}).catch(reportLedger);
  }
  /**
   * Section 84 answers §1: with a ledger run, no action reaches the page unless the run is browsing. One run
   * per claim; a retry waits again. Without a ledger (no owner database, flag off) today's path is unchanged.
   */
  async function ensureLeased(row:Registered,signal:AbortSignal){
    if(!ledger)return;
    row.ledgerId ??= ledger.start({...row.binding}).catch((error:unknown)=>{
      if(error instanceof BrowserRunAccessDenied)throw error;
      reportLedger(error);return null;
    });
    const denied=()=>new SharedBrowserGateError("no_access",`Agents can't use the browser on ${ledger.computerName}. Change it in Settings › Browser.`,false);
    let ledgerId:string|null;
    try{ledgerId=await row.ledgerId;}catch{throw denied();}
    if(!ledgerId)return;
    row.ledgerRunId=ledgerId;
    let verdict:"browsing"|"pending"|"stopped";
    try{verdict=await ledger.awaitBrowsing(ledgerId,signal);}
    catch(error){reportLedger(error);throw new SharedBrowserGateError("approval_unavailable","Browser approvals are unavailable right now. Try this step again.",true);}
    if(verdict==="pending")throw new SharedBrowserGateError("queued",`Waiting for the owner to allow the browser on ${ledger.computerName}`,true);
    if(verdict==="stopped")throw denied();
  }
  /**
   * Section 84 answers §3: an effectful action passes the run's risky-step gate before it reaches the page.
   * Returns null without a ledger run (today's path); otherwise the gate's allow for the Chat check, or throws.
   */
  async function gateAction(row:Registered,action:SharedBrowserAction,signal:AbortSignal):Promise<{riskClass:BrowserRiskClass|null;decision:NonNullable<SharedBrowserApprovalRequest["gateDecision"]>}|null>{
    if(!ledger || !row.ledgerId || !GATED_ACTIONS.has(action.action))return null;
    const ledgerId=await row.ledgerId.catch(()=>null);
    if(!ledgerId)return null;
    const unavailable=()=>new SharedBrowserGateError("approval_unavailable","Browser approvals are unavailable right now. Try this step again.",true);
    const target=await currentDriver().describeTarget?.(action,signal) ?? {facts:null,origin:"",page:""};
    const risk=classifyBrowserRisk(action,target.facts);
    const actionDigest=createHash("sha256").update(`matrix-browser-action:v1\0${JSON.stringify(action)}`).digest("hex");
    const phrase=riskPhrase(risk);
    const input:RiskyStepInput={riskClass:risk.riskClass,actionDigest,why:null,origin:target.origin,
      title:`${HARNESS_LABEL[row.binding.harness]} wants to ${phrase}`,lastStep:`${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}${target.origin?` · ${target.origin}`:""}`.slice(0,200),
      ...(target.page?{page:target.page.slice(0,80)}:{}),
      ...(risk.amountMinor!==undefined && risk.currency?{amountMinor:risk.amountMinor,currency:risk.currency}:{})};
    let verdict:Awaited<ReturnType<SharedBrowserRunLedger["gate"]>>;
    try{verdict=await ledger.gate(ledgerId,input);}catch(error){reportLedger(error);throw unavailable();}
    const allowed=(approvalId:string|null)=>({riskClass:risk.riskClass,decision:{verdict:"allow" as const,actionDigest,approvalId}});
    if(verdict.kind==="allow")return allowed(null);
    if(verdict.kind==="denied")throw new SharedBrowserGateError("skipped","The owner skipped this step",false);
    let outcome:Awaited<ReturnType<SharedBrowserRunLedger["awaitDecision"]>>;
    try{outcome=await ledger.awaitDecision(ledgerId,verdict.approvalId,signal);}catch(error){reportLedger(error);throw unavailable();}
    switch(outcome.kind){
      case "allow":return allowed(verdict.approvalId);
      case "denied":throw new SharedBrowserGateError("skipped","The owner skipped this step",false);
      case "owner_control":throw new SharedBrowserGateError("owner_control","The owner has control",true);
      case "handed_back":throw new SharedBrowserGateError("handed_back","The owner finished this step; take a new snapshot",true);
      case "stopped":throw new SharedBrowserGateError("stopped","The owner stopped this run",false);
      default:throw new SharedBrowserGateError("waiting_approval","Waiting for the owner's approval",true);
    }
  }
  const status=():SharedBrowserState=>({phase,revision,needsObservation,run:active?{chatId:active.binding.chatId,runId:active.binding.runId,harness:active.binding.harness}:null,...(handoff?{handoff}:{})});
  const currentDriver=()=>active?.publicDriver ?? options.driver;
  let stateObserver: BrowserStateObserver | undefined;
  function publish(result?: SharedBrowserActionResult) {
    try {
      stateObserver?.(status(), active ? currentDriver().agentTabIds?.() ?? [] : [], result);
    } catch (error) {
      report(error);
    }
  }
  function observeState(observer: BrowserStateObserver) {
    stateObserver = observer;
    publish();
    return () => { if (stateObserver === observer) stateObserver = undefined; };
  }
  const subscribeTabs = (driver: SharedBrowserDriver | undefined) => driver?.subscribeAgentTabs?.(() => {
    if (active && currentDriver() === driver) publish();
  });
  const unsubscribeTabs = subscribeTabs(options.driver);
  const unsubscribePublicTabs = options.publicDriver === options.driver ? undefined : subscribeTabs(options.publicDriver);
  const changed=(next:SharedBrowserState["phase"])=>{phase=next;if(["idle","agent","unavailable"].includes(next))handoff=undefined;revision++;needsObservation=true;currentDriver().invalidateObservation();publish();};
  const unavailable=()=>{changed("unavailable");return new SharedBrowserError("browser_unavailable");};
  function registered(binding:SharedBrowserBinding,caller?:AbortSignal):Registered {
    const row=runs.get(binding.runId);
    if(closed || !row || !same(row.binding,binding) || row.controller.signal.aborted || row.signal.aborted || caller?.aborted || row.expiresAt<=now()) throw new SharedBrowserError("run_unavailable");
    return row;
  }
  async function gate(enabled:boolean) { try{await options.setHumanControl(enabled);}catch(error){report(error);throw unavailable();} }
  async function detach() { try{await currentDriver().detach();}catch(error){report(error);throw unavailable();} }
  async function drain() {
    if(!running)return;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try { await Promise.race([running.catch(report),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new SharedBrowserError("browser_unavailable")),drainMs);})]); }
    catch(error){report(error);throw unavailable();} finally{clearTimeout(timer);}
  }
  function pauseRunning(action:"pause"|"takeover"|"stop") {
    changed("pausing");
    if(runningControl){runningControl.action=action;runningControl.controller.abort();}
  }
  function erase(row:Registered) { clearTimeout(row.expiryTimer);row.signal.removeEventListener("abort",row.onAbort);row.controller.abort();if(waitingResume?.row===row)waitingResume.finish(new SharedBrowserError("run_unavailable")); }
  function enqueueControl<T>(operation:()=>Promise<T>,cleanup=false):Promise<T> {
    if(!cleanup && controls>=4)throw new SharedBrowserError("browser_busy");
    controls++;
    const result=controlTail.then(operation).finally(()=>{controls--;});
    controlTail=result.then(()=>{},report);return result;
  }
  async function closeRun(runId:string) {
    const row=runs.get(runId);if(!row)return;
    if(row.closing)return row.closing;
    erase(row);
    ledgerRecord(row,(id,runLedger)=>runLedger.finish(id,{ok:true}));
    if(active!==row){runs.delete(runId);return;}
    pauseRunning("stop");
    row.closing=enqueueControl(async()=>{
      await drain();if(active!==row)return;
      await detach();await gate(true);active=undefined;changed("idle");
    },true).finally(()=>{if(runs.get(runId)===row)runs.delete(runId);});
    return row.closing;
  }
  function recordRelatedTargetHandoff(row: Registered, value: SharedBrowserDriverResult) {
    if (!value.relatedTargetHandoff || value.success || !value.handoffRequested) return undefined;
    // Keep the first handoff for each tab for the lifetime of this run.
    // Closed tabs can be replaced, so stop if this bounded history fills.
    const { targetId } = value;
    const exhausted = row.relatedTargetHandoffs.has(targetId) || row.relatedTargetHandoffs.size >= SHARED_BROWSER_MAX_OWNED_TABS;
    if (!exhausted) row.relatedTargetHandoffs.add(targetId);
    return { targetId, exhausted };
  }
  async function stopForRelatedTarget(row: Registered, targetId: string | undefined): Promise<SharedBrowserActionResult> {
    await closeRun(row.binding.runId);
    const automation = status();
    return { success: false, targetId,
      ...(automation.phase === "idle" && automation.run === null ? { automation } : {}),
      content: "Browser automation stopped because a related Chrome target could not be safely controlled. This run has ended and cannot be resumed. Continue manually in Chrome or start a new run on another page." };
  }
  const sweep=()=>{for(const row of runs.values())if(row.signal.aborted || row.expiresAt<=now())void closeRun(row.binding.runId).catch(report);};
  const timer=setInterval(sweep,15_000);timer.unref();
  const allowsSupervisedRun = (identity: Pick<SharedBrowserBinding, "ownerId" | "chatId">) =>
    (options.supervisedRunExpiresAt?.(identity) ?? Infinity) > now();
  function openRun(binding:SharedBrowserBinding,signal:AbortSignal,policy?:BrowserRunPolicy) {
    sweep();
    if(closed || signal.aborted || binding.ownerId!==options.ownerId || ![binding.chatId,binding.runId].every(x=>SAFE_ID.test(x))
      || !["pi","openclaw","hermes","codex","claude_code"].includes(binding.harness) || runs.has(binding.runId) || runs.size>=64)throw new SharedBrowserError("run_unavailable");
    if(policy && (policy.mode!=="supervised" || (policy.authorizeAction !== null && typeof policy.authorizeAction!=="function")))throw new SharedBrowserError("run_unavailable");
    const expiresAt = Math.min(now() + ttl, (policy ? options.supervisedRunExpiresAt?.(binding) : undefined) ?? Infinity);
    if (policy && options.supervisedRunExpiresAt && expiresAt <= now()) throw new SharedBrowserError("run_unavailable");
    const token=randomBytes(32).toString("base64url");
    const row:Registered={...(policy?{policy:Object.freeze({mode:"supervised" as const,authorizeAction:policy.authorizeAction})}:{}),binding:{...binding},signal,controller:new AbortController(),expiresAt,hash:digest(token),collectionId:randomUUID(),artifacts:[],relatedTargetHandoffs:new Set(),
      onAbort:()=>{void closeRun(binding.runId).catch(report);}};
    runs.set(binding.runId,row);signal.addEventListener("abort",row.onAbort,{once:true});
    if (policy && options.supervisedRunExpiresAt) {
      row.expiryTimer = setTimeout(row.onAbort, Math.max(0, expiresAt - now()));
      row.expiryTimer.unref?.();
    }
    return{token,expiresAt:row.expiresAt,close:()=>row.closing ?? (runs.get(binding.runId)===row ? closeRun(binding.runId) : Promise.resolve())};
  }
  function resolveCapability(token:string):SharedBrowserBinding|null {
    if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
    const hash=digest(token);
    for(const row of runs.values())if(timingSafeEqual(row.hash,hash)){try{return{...registered(row.binding).binding};}catch(error){if(error instanceof SharedBrowserError)return null;throw error;}}
    return null;
  }
  async function awaitResume(row:Registered,signal:AbortSignal) {
    if(waitingResume)throw new SharedBrowserError("browser_busy");
    await new Promise<void>((resolve,reject)=>{
      const signals=[signal,row.signal,row.controller.signal];
      const abort=()=>finish(new SharedBrowserError("run_unavailable"));
      const timer=setTimeout(abort,Math.max(1,Math.min(5*60_000,row.expiresAt-now())));
      const finish=(error?:SharedBrowserError)=>{
        if(waitingResume?.row!==row)return;
        waitingResume=undefined;clearTimeout(timer);for(const source of signals)source.removeEventListener("abort",abort);
        if(error)reject(error);else resolve();
      };
      waitingResume={row,finish};for(const source of signals)source.addEventListener("abort",abort,{once:true});
      if(signals.some(source=>source.aborted))abort();
    });
  }
  async function execute(binding:SharedBrowserBinding,raw:SharedBrowserAction,signal:AbortSignal):Promise<SharedBrowserActionResult> {
    const parsed=SharedBrowserActionSchema.safeParse(raw);if(!parsed.success)throw new SharedBrowserError("invalid_action");
    const row=registered(binding,signal);
    if(parsed.data.action==="status")return{success:true,automation:status()};
    // Only a ledger adds an await here, so the broker's ordering without one is unchanged.
    if(ledger){await ensureLeased(row,signal);registered(binding,signal);}
    const policy = row.policy;
    if (policy?.authorizeAction === null) throw new SharedBrowserError("approval_unavailable");
    if(controls>0)throw new SharedBrowserError("browser_changed");
    if(queued>=16)throw new SharedBrowserError("browser_busy");
    let admittedRevision=revision;
    if(active && active!==row)throw new SharedBrowserError("browser_busy");
    if(active && phase==="human")throw new SharedBrowserError("browser_changed");
    if(active && phase==="paused"){
      await awaitResume(row,signal);registered(binding,signal);
      await controlTail;
      if(parsed.data.action!=="snapshot")throw new SharedBrowserError("observe_again");
      admittedRevision=revision;
    }
    if(!["idle","agent"].includes(phase))throw new SharedBrowserError("browser_changed");
    if(active && phase!=="agent")throw new SharedBrowserError("browser_changed");
    queued++;
    const result=actionTail.then(async():Promise<SharedBrowserDriverResult>=>{
      if(registered(binding,signal)!==row)throw new SharedBrowserError("run_unavailable");
      if(admittedRevision!==revision || active && active!==row || active && phase!=="agent")throw new SharedBrowserError("browser_changed");
      if (parsed.data.action === "tab_new" && parsed.data.context === "public") {
        if (!options.publicDriver) throw new SharedBrowserError("browser_unavailable");
        if (active && row.publicDriver !== options.publicDriver) throw new SharedBrowserError("invalid_action");
        row.publicDriver = options.publicDriver;
      }
      if (row.publicDriver && parsed.data.action === "download") throw new SharedBrowserError("invalid_action");
      const actionControl={controller:new AbortController(),action:undefined as "pause"|"takeover"|"stop"|undefined};
      runningControl=actionControl;
      const request=(async()=>{
        if(!active){active=row;changed("resuming");const claimRevision=revision;await gate(false);if(registered(binding,signal)!==row)throw new SharedBrowserError("run_unavailable");
          if(revision!==claimRevision || phase!=="resuming")throw new SharedBrowserError("browser_changed");changed("agent");}
        if(needsObservation && ["click","type","select","wait","download"].includes(parsed.data.action))throw new SharedBrowserError("observe_again");
        if(parsed.data.action==="download" && row.artifacts.length>=64)throw new SharedBrowserError("browser_busy");
        let value:SharedBrowserDriverResult;
        try {
          const gateRevision=revision;
          const gated=await gateAction(row,parsed.data,AbortSignal.any([signal,row.signal,row.controller.signal,actionControl.controller.signal]));
          if(gated && (registered(binding,signal)!==row || revision!==gateRevision || phase!=="agent"))throw new SharedBrowserError("browser_changed");
          if(policy){
            const approvalRevision=revision;
            await authorizeSharedBrowserAction(policy,{binding:row.binding,action:parsed.data,...(gated?{gateDecision:gated.decision}:{}),
              signal:AbortSignal.any([signal,row.signal,row.controller.signal,actionControl.controller.signal,AbortSignal.timeout(5*60_000)])});
            if(registered(binding,signal)!==row || revision!==approvalRevision || phase!=="agent")throw new SharedBrowserError("browser_changed");
          }
          const startedAt=now();
          value=await currentDriver().execute(parsed.data,AbortSignal.any([signal,row.signal,row.controller.signal,actionControl.controller.signal,AbortSignal.timeout(30_000)]));
          const stepOutcome={success:value.success,durationMs:Math.max(0,now()-startedAt),riskClass:gated?.riskClass ?? null};
          const stepAction=parsed.data;
          ledgerRecord(row,(id,runLedger)=>runLedger.step(id,stepAction,stepOutcome));
        } catch(error) {
          // Owner control invalidates this action, but waits for the driver's
          // promise so its physical cleanup finishes before detach is allowed.
          if(actionControl.controller.signal.aborted)throw new SharedBrowserInterruptedError(actionControl.action??"stop");
          throw error;
        }
        if(parsed.data.action==="download" && value.success && value.artifact){
          row.artifacts.push(value.artifact);
          if(options.exportArtifacts)try{value.collectionManifest=await options.exportArtifacts(row.collectionId,[...row.artifacts]);}
          catch(error){report(error);value.success=false;value.content="The original document was saved, but its collection manifest needs owner review before continuing.";}
        }
        // Physical cleanup may finish a download after Pause was requested.
        // Persist its receipt before interruption so Resume cannot lose or replay it.
        if(active===row)publish(value);
        if(actionControl.controller.signal.aborted){
          const content=!value.success&&(value.handoffRequested||value.artifact)?value.content:undefined;
          if(content)handoff={content};
          const receipt=value.artifact?{artifact:value.artifact,collectionManifest:value.collectionManifest}:undefined;
          const action = actionControl.action ?? "stop";
          const relatedTarget = action === "stop" ? undefined : recordRelatedTargetHandoff(row, value);
          throw new SharedBrowserInterruptedError(action,content,receipt,relatedTarget);
        }
        // A completed recovery handoff must reach owner control even when the
        // individual action was cancelled. The run registration still has to
        // be live; only the already-finished action signal is ignored here.
        if(registered(binding,value.success||!value.handoffRequested?signal:undefined)!==row)throw new SharedBrowserError("run_unavailable");
        if(phase==="agent")needsObservation=parsed.data.action!=="snapshot" || !value.success || !value.observationId;return value;
      })();
      running=request;
      let value:SharedBrowserDriverResult;
      try {
        try { value=await request; }
        finally {if(running===request)running=undefined;if(runningControl===actionControl)runningControl=undefined;}
      } catch(error) {
        if (error instanceof SharedBrowserInterruptedError && error.relatedTarget?.exhausted && active === row) {
          return stopForRelatedTarget(row, error.relatedTarget.targetId);
        }
        if(error instanceof SharedBrowserError) {
          if(error.code==="browser_unavailable")unavailable();
          else if(error.dispatched && active===row) {
            changed(phase);
            // An acknowledged cancellation may already have changed the page.
            // Drain/detach before owner review; never replay its queued successor.
            if(phase==="agent")await control(options.ownerId,{action:"takeover"});
          }
          throw error;
        }
        report(error);throw unavailable();
      }
      // Handoff must finish controller cleanup before acknowledging owner
      // input. The driver request has settled, so it is safe to drain here.
      if(!value.success && active===row && phase==="agent"){
        const relatedTarget = recordRelatedTargetHandoff(row, value);
        if (relatedTarget?.exhausted) return stopForRelatedTarget(row, relatedTarget.targetId);
        if(value.handoffRequested&&value.content)handoff={content:value.content};
        await control(options.ownerId,{action:"takeover"});
        if(signal.aborted)throw new SharedBrowserError("run_unavailable");
      }
      return value;
    }).finally(()=>{queued--;});
    actionTail=result.then(()=>{},report);
    let outcome:SharedBrowserDriverResult;
    try { outcome=await result; }
    catch(error) {
      if(!(error instanceof SharedBrowserInterruptedError) || !["pause","takeover"].includes(error.action))throw error;
      // Physical cleanup and actionTail are complete. Keep only the logical
      // tool call pending, so Resume can safely return a fresh observation.
      const resumedSignal=AbortSignal.any([signal,AbortSignal.timeout(SHARED_BROWSER_ACTION_DEADLINE_MS)]);
      await controlTail;
      if(registered(binding,resumedSignal)!==row || active!==row)throw new SharedBrowserError("run_unavailable");
      if(["paused","human"].includes(phase)){await awaitResume(row,resumedSignal);await controlTail;}
      else if(phase!=="agent")throw new SharedBrowserError("run_unavailable");
      if(registered(binding,resumedSignal)!==row || active!==row || status().phase!=="agent")throw new SharedBrowserError("browser_changed");
      const resumed=await execute(binding,{action:"snapshot"},resumedSignal);
      if(error.relatedTarget || !error.content)return{...resumed,...error.receipt};
      return{...resumed,...error.receipt,content:[error.content,resumed.content].filter((content):content is string=>Boolean(content)).join("\n\n").slice(0,32_000)};
    }
    const { relatedTargetHandoff, ...value } = outcome;
    if(value.success || !value.handoffRequested)return value;
    // Keep the native tool call alive while the owner signs in. Wait outside
    // actionTail so Resume can drain/detach; resume observation, never the
    // original mutation. Recursive handoffs inherit this first deadline.
    const resumedSignal=AbortSignal.any([signal,AbortSignal.timeout(SHARED_BROWSER_ACTION_DEADLINE_MS)]);
    if(registered(binding,resumedSignal)!==row)throw new SharedBrowserError("run_unavailable");
    await controlTail;
    if(active!==row)throw new SharedBrowserError("run_unavailable");
    if(["human","paused"].includes(phase))await awaitResume(row,resumedSignal);
    if(registered(binding,resumedSignal)!==row)throw new SharedBrowserError("run_unavailable");
    await controlTail;
    if(active!==row || phase!=="agent")throw new SharedBrowserError("browser_changed");
    const resumed=await execute(binding,{action:"snapshot"},resumedSignal);
    if(relatedTargetHandoff || !value.content)return resumed;
    return{...resumed,content:[value.content,resumed.content].filter((content):content is string=>Boolean(content)).join("\n\n").slice(0,32_000)};
  }
  async function control(ownerId:string,raw:SharedBrowserControl,tabId?:string):Promise<SharedBrowserState> {
    if(closed || ownerId!==options.ownerId)throw new SharedBrowserError("run_unavailable");
    const parsed=SharedBrowserControlSchema.safeParse(raw);if(!parsed.success)throw new SharedBrowserError("invalid_action");
    if(controls>=4)throw new SharedBrowserError("browser_busy");
    const {action}=parsed.data;
    if(tabId !== undefined) {
      const allowed = action === "takeover" ? phase === "agent" || phase === "paused"
        : action === "resume" && (phase === "human" || phase === "paused");
      if (!active || controls > 0 || !allowed || !currentDriver().agentTabIds?.().includes(tabId)) {
        throw new SharedBrowserError("browser_changed");
      }
    }
    if(action==="pause" && !active)throw new SharedBrowserError("run_unavailable");
    // Invalidate queued work immediately, before waiting for the current action.
    if(action!=="resume")pauseRunning(action);
    return enqueueControl(async()=>{
      if(closed)throw new SharedBrowserError("run_unavailable");
      await drain();
      if(action==="stop") { const row=active;if(row)erase(row);await detach();await gate(true);active=undefined;if(row)runs.delete(row.binding.runId);changed("idle"); }
      else if(action==="resume") {
        const row=active;
        if(!row || !["human","paused"].includes(phase))throw new SharedBrowserError("run_unavailable");
        registered(row.binding);changed("resuming");const resumeRevision=revision;await gate(false);registered(row.binding);
        if(active!==row || revision!==resumeRevision || phase!=="resuming")throw new SharedBrowserError("browser_changed");
        changed("agent");waitingResume?.finish();
      } else { await detach();await gate(action==="takeover"); changed(active?(action==="takeover"?"human":"paused"):"idle"); }
      return status();
    });
  }
  function ownerOperation<T>(ownerId:string,operation:()=>Promise<T>):Promise<T> {
    if(closed || ownerId!==options.ownerId || controls>0 || !["idle","human"].includes(phase))throw new SharedBrowserError("browser_changed");
    return enqueueControl(async()=>{
      if(closed || !["idle","human"].includes(phase))throw new SharedBrowserError("browser_changed");
      return operation();
    });
  }
  async function close() {
    if(closed)return;closed=true;clearInterval(timer);
    unsubscribeTabs?.();unsubscribePublicTabs?.();
    for(const row of runs.values())erase(row);
    pauseRunning("stop");
    try{await enqueueControl(async()=>{await drain();await detach();await gate(true);active=undefined;runs.clear();changed("idle");},true);}catch(error){report(error);}
  }
  /**
   * The live view's frames for a ledger run that is open on this broker (spec 2787 browser-use). Watch-only:
   * null when the run isn't here or the driver can't screencast; `start` returns the stop.
   */
  function screencastFor(ledgerRunId:string):{start(onFrame:(frame:ScreencastFrame)=>void):()=>void}|null{
    let row:Registered|undefined;
    for(const candidate of runs.values())if(candidate.ledgerRunId===ledgerRunId && !candidate.signal.aborted){row=candidate;break;}
    const driver=row?.publicDriver ?? options.driver;
    if(!row || !driver.screencast)return null;
    return{start:(onFrame)=>driver.screencast?.(onFrame) ?? (()=>{})};
  }
  /**
   * Live-view input (V2): only while the owner has control (`human`) of this exact ledger run. Returns false
   * otherwise, so a stale viewer can never type into the agent's page.
   */
  async function ownerInput(ledgerRunId:string,calls:readonly CdpInputCall[]):Promise<boolean>{
    const row=active;
    if(closed || phase!=="human" || !row || row.ledgerRunId!==ledgerRunId)return false;
    const driver=row.publicDriver ?? options.driver;
    if(!driver.input)return false;
    await driver.input(calls,AbortSignal.any([row.signal,AbortSignal.timeout(5_000)]));
    return true;
  }
  /**
   * V2b: Take control / Hand back from a run card (section 84) on the run that is active here. False when the
   * run isn't this broker's active one, so the caller leaves the broker alone.
   */
  async function controlLedgerRun(ledgerRunId:string,action:"takeover"|"resume"):Promise<boolean>{
    if(closed || !active || active.ledgerRunId!==ledgerRunId)return false;
    await control(options.ownerId,{action});
    return true;
  }
  return{openRun,execute,closeRun,resolveCapability,status,observeState,control,ownerOperation,close,allowsSupervisedRun,authorizeAction:options.authorizeAction,screencastFor,ownerInput,controlLedgerRun};
}
export type SharedBrowserBroker=ReturnType<typeof createSharedBrowserBroker>;
