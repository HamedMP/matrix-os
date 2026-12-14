import {BotTaskExecutorControl} from "./BotTaskExecutorControl.js";
import { CustomBotEditor } from './CustomBotEditor.js';
import { BotEditorApps } from './BotEditorApps.js';
import type { BotAuthorityView, CanonicalProviderCatalog, ChatAgent, ChatAgentRecipeCatalog } from '@matrix-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../Dialog.js';
import { deriveCanonicalProviderChoices } from '../../canonical-provider-choice.js';
import { AgentEditor, type AgentDraft } from '../AgentEditor.js';
import { AgentAvatar } from '../AgentAvatar.js';
import { chatAgentSurfaceStyle } from '../theme.js';
import { agentRecipePatch, editableAgentRecipe } from '../recipe-edit.js';
import type { ChatAgentClient } from '../client.js';

// Only resolve installed skills for a saved recipe. This dialog does not
// discover connections or assign any new integration access.
function useSavedRecipeSkills(client: ChatAgentClient, agent: ChatAgent, active: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; catalog: ChatAgentRecipeCatalog | null } | null>(null);
  const needed = active && Boolean(agent.recipeRef && agent.recipe?.skills.length);
  useEffect(() => {
    if (!needed) return;
    let current = true;
    void client.recipeCatalog().then(catalog => {
      if (!current) return;
      // Request-local membership is bounded by the saved recipe's eight-skill limit.
      const pinned = new Set(agent.recipe?.skills);
      const skills = catalog.enabled ? catalog.skills.filter(skill => pinned.has(skill.id)) : [];
      setResult({ attempt, catalog: { enabled: catalog.enabled, skills, services: [] } });
    }).catch((failure: unknown) => {
      console.warn('[bots] Recipe catalog unavailable:', failure instanceof Error ? failure.name : 'UnknownError');
      if (current) setResult({ attempt, catalog: null });
    });
    return () => { current = false; };
  }, [agent, attempt, client, needed]);
  const loaded = needed && result?.attempt === attempt ? result : null;
  return {
    recipeCatalog: loaded?.catalog ?? null,
    recipeLoading: needed && !loaded,
    recipeError: loaded?.catalog === null ? 'Recipe options are unavailable.' : '',
    onRetryRecipe: () => setAttempt(value => value + 1),
  };
}

export function BotEditDialog({ agent, client, catalog, catalogLoading, authority, onClose, onSaved }: {
  authority?: BotAuthorityView | null; agent: ChatAgent; client: ChatAgentClient; catalog?: CanonicalProviderCatalog | null; catalogLoading?: boolean;
  onClose(): void; onSaved(agent: ChatAgent): void;
}) {
  const owner = useRef({ client, agentId: agent.id, mounted: true });
  owner.current.client = client; owner.current.agentId = agent.id;
  useEffect(() => { const scope = owner.current; scope.mounted = true; return () => { scope.mounted = false; }; }, []);
  // The parent refreshes its library while this dialog is open. Keep the
  // original snapshot so a concurrent edit still triggers a revision conflict.
  const [base] = useState(() => ({ client, agent }));
  const sameScope = client === base.client && agent.id === base.agent.id;
  useEffect(() => {
    if (!sameScope) onClose();
  }, [sameScope, onClose]);
  const [draft, setDraft] = useState<AgentDraft>(() => ({
    name: agent.name, description: agent.description, instructions: agent.instructions, selection: agent.selection,
    requestId: 'edit', recipe: editableAgentRecipe(agent),
  }));
  const recipeResources = useSavedRecipeSkills(base.client, base.agent, sameScope && Boolean(draft.recipe));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  if (!sameScope) return null;
  const save = async () => {
    if (pending) return;
    const selectionChanged = JSON.stringify(draft.selection) !== JSON.stringify(base.agent.selection);
    if (catalogLoading && selectionChanged) return;
    const isCurrent = () => owner.current.mounted && owner.current.client === client && owner.current.agentId === agent.id;
    setPending(true); setError('');
    try {
      const updated = await client.update(agent.id, { name: draft.name.trim(), description:draft.description, instructions:draft.instructions,
        ...(draft.selection && selectionChanged ? { selection: draft.selection } : {}),
        ...agentRecipePatch(base.agent, draft.recipe), baseRevision: base.agent.revision,
      });
      if (isCurrent()) { onSaved(updated); onClose(); }
    } catch (failure: unknown) {
      console.warn('[bots] Edit unavailable:', failure instanceof Error ? failure.name : 'UnknownError');
      if (isCurrent()) setError('Could not save this bot. Refresh and try again.');
    } finally { if (isCurrent()) setPending(false); }
  };
  return <Dialog open aria-label='Edit bot' className='matrix-agent-edit-dialog' onClose={()=>{ if(!pending) onClose(); }} style={{...chatAgentSurfaceStyle, width:'min(92vw,460px)', maxHeight:'85vh', overflowY:'auto'}}>
    <header className='flex items-center gap-3'><AgentAvatar id={agent.id} name={agent.name} size='small'/><div className='min-w-0 flex-1'><h2 className='text-base font-semibold'>Edit bot</h2><p className='text-xs'>{agent.name}</p></div><button type='button' aria-label='Close bot editor' className='matrix-chat-agent-button rounded-lg px-2 py-1 text-sm' disabled={pending} onClick={onClose}>×</button></header>
    {!base.agent.recipeRef ? <CustomBotEditor agent={base.agent} draft={draft} pending={pending} catalog={catalog} catalogLoading={catalogLoading} change={value=>setDraft(current=>({...current,...value}))} onSave={save} onCancel={onClose}/> : <AgentEditor botClient={client.bots} draft={draft} editing={base.agent} pending={pending} models={catalog ? deriveCanonicalProviderChoices(catalog):[]} catalog={catalog} catalogLoading={catalogLoading} {...recipeResources} connections={[]} connectionError='' change={value=>setDraft(current=>({...current,...value}))} onSave={save} onArchive={async()=>{}} onBack={onClose} allowArchive={false} cancelLabel='Cancel' apps={<BotEditorApps agentId={agent.id} client={client} authority={authority}/>}/>}
    {agent.recipeRef && client.bots ? <section className="mt-4 grid gap-2"><p className="text-xs">Task executor changes are saved immediately.</p><BotTaskExecutorControl client={client.bots} agentId={agent.id} pending={pending} /></section> : null}
    {error ? <p role='alert' className='mt-3 text-xs'>{error}</p>:null}
  </Dialog>;
}
