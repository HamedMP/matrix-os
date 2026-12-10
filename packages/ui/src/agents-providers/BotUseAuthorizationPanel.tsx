import {useEffect, useRef, useState} from "react";
import {Checkbox} from "../Checkbox.js";
import type {BotConnectionClient} from "../chat-agents/bots/provider-connections-client.js";
import {useBotConnections} from "../chat-agents/bots/use-bot-connections.js";

/** Revokes Matrix Bot use without signing out native coding-agent consumers. */
export function BotUseAuthorizationPanel({client, harness, disabled, refreshKey}: {client: BotConnectionClient; harness: "codex" | "claude"; disabled: boolean; refreshKey?:string}) {
 const state = useBotConnections(client,refreshKey);
 const connection = state.connections?.connections.find(item => item.id === (harness === "codex" ? "matrix_chatgpt_plan" : "claude_code_tasks"));
 const mayEnable = connection?.availability === "available" || connection?.unavailableReason === "authorization_required";
 const [background, setBackground] = useState(false), [pending, setPending] = useState(false), [failure, setFailure] = useState<string | null>(null);
 const owner = useRef({client, harness, mounted:true, controller:new AbortController()});
 if (owner.current.client !== client || owner.current.harness !== harness) owner.current = {client,harness,mounted:true,controller:new AbortController()};
 useEffect(() => {const scope=owner.current; scope.mounted=true; if(scope.controller.signal.aborted) scope.controller=new AbortController(); return () => {scope.mounted=false; scope.controller.abort();};}, [client,harness]);
 useEffect(() => {setBackground(connection?.authorization.background ?? false);}, [client, connection?.authorization.revision]);
 useEffect(() => {setFailure(null); setPending(false);}, [client,harness]);
 const update = async (enabled: boolean) => {
   if (!connection || disabled || pending || (enabled && !mayEnable)) return;
   const scope = owner.current;
   setPending(true); setFailure(null);
   try {
     await client.authorizeConnection(connection.id, {baseRevision: connection.authorization.revision, enabled, background: enabled && background}, scope.controller.signal);
     if (owner.current === scope && scope.mounted) state.refresh();
   } catch (caught) {
     console.warn("[bot-connections] Authorization unavailable:", caught instanceof Error ? caught.name : typeof caught);
     if (owner.current === scope && scope.mounted) {setFailure("Couldn’t update rabbit permissions."); state.refresh();}
   } finally {if (owner.current === scope && scope.mounted) setPending(false);}
 };
 return <section className="matrix-ap-workflow" aria-label={harness === "codex" ? "ChatGPT rabbit permissions" : "Claude Code rabbit permissions"}>
   <h3>{harness === "codex" ? "Use for rabbits" : "Use for rabbit tasks"}</h3>
   <p className="matrix-ap-help">{harness === "codex" ? "Matrix needs its own ChatGPT authorization before a rabbit can use your plan." : "Rabbit tasks use the Claude Code account connected on this computer. This does not sign in again."}</p>
   <p className="matrix-ap-help">The rabbit’s coordinator has a separate model connection and funding source.</p>
   {state.loading ? <p role="status">Loading rabbit permissions…</p> : null}
   {state.error ? <p role="alert">Couldn’t load rabbit permissions.</p> : null}
   {connection?.availability === "unavailable" && connection.unavailableReason !== "authentication_required" ? <p role="status" className="matrix-ap-help">{connection.unavailableReason === "provider_access_required" ? "ChatGPT plan access for rabbits requires provider approval for this deployment." : "Rabbit tasks are unavailable on this computer."}</p> : null}
   {connection && !mayEnable && (connection.availability === "setup_required" || connection.unavailableReason === "authentication_required") ? <p role="status" className="matrix-ap-help">Connect the native account on this computer before enabling rabbit tasks.</p> : null}
   {connection && mayEnable ? <>
     <p role="status">{connection.authorization.enabled ? "Available for rabbits" : "Not enabled for rabbits"}</p>
     <label className="matrix-ap-uninstall-choice"><Checkbox tone="studio" checked={background} disabled={disabled || pending} onCheckedChange={value => setBackground(value === true)}/>Allow scheduled and background rabbit tasks<span>Uses your subscription when a rabbit runs without a message from you.</span></label>
     <div className="matrix-ap-workflow-actions">
       <button type="button" className="matrix-ap-button" disabled={disabled || pending} onClick={() => void update(true)}>{pending ? "Updating…" : connection.authorization.enabled ? "Save rabbit permissions" : harness === "codex" ? "Enable for rabbits" : "Enable for rabbit tasks"}</button>
       {connection.authorization.enabled ? <button type="button" className="matrix-ap-link-button" disabled={disabled || pending} onClick={() => void update(false)}>Disconnect from rabbits</button> : null}
     </div>
   </> : null}
   {connection?.authorization.enabled && !mayEnable ? <button type="button" className="matrix-ap-link-button" disabled={disabled || pending} onClick={() => void update(false)}>Disconnect from rabbits</button> : null}
   {failure ? <p role="alert" className="matrix-ap-help">{failure}</p> : null}
   {state.error || failure ? <button type="button" className="matrix-ap-button" disabled={pending} onClick={state.refresh}>Check again</button> : null}
 </section>;
}
