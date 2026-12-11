import { useEffect, useState } from "react";
import type { ChatAgent } from "@matrix-os/contracts";
import { savedBotProposals, type AgentProfilePatch, type SavedBotProposal } from "./bot-setup-review.js";
import { Button } from "../../Button.js";
import type { ChatAgentClient } from "../client.js";

/** Fetch negotiated structured output only after the gateway published a proposal in this direct Chat. */
export function useSavedBotProposal(client: ChatAgentClient | undefined, chatId: string | undefined, agentId: string | null, runId?: string) {
  const [read, setRead] = useState<{ client: ChatAgentClient; chatId: string; agentId: string; runId: string;
    attempt: number; proposal?: SavedBotProposal; error?: true } | null>(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!client?.setupChat || !chatId || !agentId || !runId) return;
    let current = true;
    const request = { client, chatId, agentId, runId, attempt };
    void client.setupChat.detail(chatId).then(detail => {
      if (!current) return;
      const proposal = savedBotProposals(detail, chatId, agentId).find(row => row.runId === runId);
      setRead({ ...request, proposal });
    }).catch((failure: unknown) => {
      if (!current) return;
      console.warn("[bots] Suggested settings unavailable:", failure instanceof Error ? failure.name : "UnknownError");
      setRead({ ...request, error: true });
    });
    return () => { current = false; };
  }, [client, chatId, agentId, runId, attempt]);
  const result = read?.client === client && read?.chatId === chatId && read?.agentId === agentId && read?.runId === runId
    && read?.attempt === attempt ? read : null;
  return { proposal: result?.proposal, error: Boolean(result?.error), retry: () => retry(value => value + 1) };
}

const labels = { name: "Name", description: "Description", instructions: "Instructions" } as const;

export function BotSettingsProposal({ proposal, agent, save }: { proposal: SavedBotProposal; agent: ChatAgent; save(): Promise<void> }) {
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  if (proposal.agentId !== agent.id || agent.archived) return null;
  const keys = Object.keys(proposal.patch) as (keyof AgentProfilePatch)[];
  const matches = keys.every(key => agent[key] === proposal.patch[key]);
  if (saved || agent.revision > proposal.revision && matches) return <p role="status" className="text-sm">Agent settings match this suggestion.</p>;
  if (agent.revision !== proposal.revision) return <p role="status" className="text-sm">Agent settings have changed since this suggestion.</p>;
  return <section aria-label="Suggested Agent changes" className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
    <p className="font-medium">Suggested changes</p>
    <dl className="grid gap-2">{keys.map(key =>
      <div key={key}><dt className="font-medium">{labels[key]}</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {proposal.patch[key] || "(empty)"}
      </dd></div>)}</dl>
    <Button size="sm" className="justify-self-start" disabled={pending || matches} onClick={async () => {
      if (pending) return;
      setPending(true); setError("");
      try { await save(); setSaved(true); }
      catch (failure: unknown) {
        console.warn("[bots] Suggested changes could not be saved:", failure instanceof Error ? failure.name : "UnknownError");
        setError("Could not confirm these changes. Reopen this Chat to check the saved settings.");
      } finally { setPending(false); }
    }}>{pending ? "Saving…" : "Save changes"}</Button>
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
