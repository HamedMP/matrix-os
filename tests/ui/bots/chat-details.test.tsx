// @vitest-environment jsdom
import React from 'react';
import type { ChatAgent, ChatAgentListResponse } from '@matrix-os/contracts';
import { createChatAgentClient, type ChatAgentClient } from '../../../packages/ui/src/chat-agents/client.js';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BotEditDialog } from '../../../packages/ui/src/chat-agents/bots/BotEditDialog.js';
import { BotChatPanel } from '../../../packages/ui/src/chat-agents/bots/BotChatPanel.js';
import { clientFixture, saved } from '../../desktop/chat-agents-fixture.js';
import { createCanonicalProviderCatalogFixture } from '../../contracts/fixtures/canonical-chat.js';
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterEach(cleanup);
it('opens persistent bot details and edits only a supported managed model at its revision',async()=>{
 const catalog=createCanonicalProviderCatalogFixture(); const base=catalog.instances[0]!;
 catalog.instances.push({...base,id:'matrix_pi_default',driverKind:'matrix_pi',displayName:'Pi',connectionLabel:'Matrix AI',supports:{...base.supports,interactionModes:['default'],permissionModes:['full_access']},defaultSelection:{instanceId:'matrix_pi_default',model:base.models[0]!.id}});
 const bot={...saved,recipeRef:{recipeId:'writer',version:'1'},selection:{instanceId:'matrix_bot_default',model:'automatic'}};
 const c=clientFixture(); c.list.mockResolvedValue({enabled:true,agents:[bot]}); c.update.mockImplementation(async(_,input)=>({...bot,...input,revision:bot.revision+1}));
 c.bots={directBot:vi.fn(async()=>bot.id),interactions:vi.fn(async()=>[]),tasks:vi.fn(async()=>[]),authority:vi.fn(async()=>({grants:[],connections:[],memory:{items:[]},routines:[],pendingInteractions:[]}))} as never;
 render(<BotChatPanel chatId='chat_bot' client={c} catalog={catalog}/>);
 await screen.findByText(bot.name);
 fireEvent.click(screen.getByRole('button',{name:'Details'}));
 expect(screen.getByText(bot.instructions)).toBeTruthy();
 const picker=screen.getByRole('combobox',{name:'Bot model'});
 expect(screen.queryByRole('option',{name:/Codex/})).toBeNull();
 fireEvent.change(picker,{target:{value:JSON.stringify(['matrix_pi_default',base.models[0]!.id])}});
 await waitFor(()=>expect(c.update).toHaveBeenCalledWith(bot.id,{selection:{instanceId:'matrix_pi_default',model:base.models[0]!.id},baseRevision:bot.revision}));
});
it('ignores an edit response after leaving that Bot',async()=>{
 let finish!:(value:ChatAgent)=>void;
 const c=clientFixture();vi.mocked(c as ChatAgentClient).update.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 const onSaved=vi.fn(),onClose=vi.fn();
 const bot={...saved,recipeRef:{recipeId:'writer',version:'1'}};
 const view=render(<BotEditDialog agent={bot} client={c} onSaved={onSaved} onClose={onClose}/>);
 fireEvent.click(screen.getByRole('button',{name:'Save changes'}));
 await waitFor(()=>expect(c.update).toHaveBeenCalledOnce());
 view.unmount();finish({...bot,name:'Old response'});await Promise.resolve();await Promise.resolve();
 expect(onSaved).not.toHaveBeenCalled();expect(onClose).not.toHaveBeenCalled();
});
it('disables retained catalog choices during refresh and keeps a saved revision over an older list response',async()=>{
 const catalog=createCanonicalProviderCatalogFixture();const base=catalog.instances[0]!;
 catalog.instances.push({...base,id:'matrix_pi_default',driverKind:'matrix_pi',displayName:'Pi',connectionLabel:'Matrix AI',supports:{...base.supports,interactionModes:['default'],permissionModes:['full_access']},defaultSelection:{instanceId:'matrix_pi_default',model:base.models[0]!.id}});
 const bot={...saved,recipeRef:{recipeId:'writer',version:'1'},selection:{instanceId:'matrix_bot_default',model:'automatic'}};
 const c=clientFixture();c.list.mockResolvedValue({enabled:true,agents:[bot]});
 c.update.mockImplementation(async(_,input)=>({...bot,...input,revision:bot.revision+1}));
 c.bots={directBot:vi.fn(async()=>bot.id),interactions:vi.fn(async()=>[]),tasks:vi.fn(async()=>[]),authority:vi.fn(async()=>({grants:[],connections:[],memory:{items:[]},routines:[],pendingInteractions:[]}))} as never;
 const view=render(<BotChatPanel chatId='chat_bot' client={c} catalog={catalog} refreshKey={0}/>);
 await screen.findByText(bot.name);fireEvent.click(screen.getByRole('button',{name:'Details'}));
 view.rerender(<BotChatPanel chatId='chat_bot' client={c} catalog={catalog} catalogLoading refreshKey={0}/>);
 expect((screen.getByRole('combobox',{name:'Bot model'}) as HTMLSelectElement).disabled).toBe(true);
 fireEvent.change(screen.getByRole('combobox',{name:'Bot model'}),{target:{value:JSON.stringify(['matrix_pi_default',base.models[0]!.id])}});
 expect(c.update).not.toHaveBeenCalled();
 let finish!:(value:ChatAgentListResponse)=>void;vi.mocked(c as ChatAgentClient).list.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 view.rerender(<BotChatPanel chatId='chat_bot' client={c} catalog={catalog} refreshKey={1}/>);
 await waitFor(()=>expect(finish).toBeTypeOf('function'));
 fireEvent.change(screen.getByRole('combobox',{name:'Bot model'}),{target:{value:JSON.stringify(['matrix_pi_default',base.models[0]!.id])}});
 await waitFor(()=>expect(c.update).toHaveBeenCalledOnce());
 await waitFor(()=>expect((screen.getByRole('combobox',{name:'Bot model'}) as HTMLSelectElement).value).toBe(JSON.stringify(['matrix_pi_default',base.models[0]!.id])));
 finish({enabled:true,agents:[bot]});await Promise.resolve();await Promise.resolve();
 expect((screen.getByRole('combobox',{name:'Bot model'}) as HTMLSelectElement).value).toBe(JSON.stringify(['matrix_pi_default',base.models[0]!.id]));
});


const recipeBot: ChatAgent = {
  ...saved,
  recipeRef: { recipeId: 'custom-coordinator', version: '1' },
  selection: { instanceId: 'matrix_pi_default', model: 'sonnet' },
  recipe: { skills: [], integrations: [], output: 'Weekly report' },
};

it('sends an explicit recipe removal only on Save and reopens without the supplemental recipe', async () => {
  const { recipe: _removed, ...retained } = recipeBot;
  const updated = { ...retained, revision: 2 };
  const request = vi.fn().mockResolvedValue(updated);
  const client = { ...createChatAgentClient(request), bots: undefined };
  const onSaved = vi.fn<(agent: ChatAgent) => void>();
  const open = (agent: ChatAgent) => render(<BotEditDialog agent={agent} client={client} onSaved={onSaved} onClose={vi.fn()} />);
  const dialog = open(recipeBot);
  fireEvent.click(screen.getByRole('button', { name: 'Remove recipe' }));
  expect(screen.getByText(/will be removed when you save/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/chat-agents/bot_meeting01', 'PATCH', {
    name: saved.name, instructions: saved.instructions, description: saved.description, baseRevision: 1, recipe: null,
  });
  dialog.unmount();
  open(onSaved.mock.calls[0]![0]);
  expect(screen.queryByRole('button', { name: 'Remove recipe' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Expected output' })).toBeNull();
});

it('keeps an edited output through a failed save and retries only the editable fields', async () => {
  const recipe = { ...recipeBot.recipe!, integrations: [{ service: 'gmail', accountLabel: 'Work' }] };
  const agent = { ...recipeBot, recipe: { ...recipe, jevInboxTriage: {
    version: 1 as const, ownerId: 'test-owner', service: 'gmail' as const, accountLabel: 'Work',
    connectionId: 'conn_test', expectedEmail: 'test@example.com',
  } } };
  const output = 'A one-page brief';
  const updated = { ...agent, revision: 2, recipe: { ...recipe, output } };
  const request = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(updated);
  const client = { ...createChatAgentClient(request), bots: undefined };
  const onSaved = vi.fn(), onClose = vi.fn();
  const view = render(<BotEditDialog agent={agent} client={client} onSaved={onSaved} onClose={onClose} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Expected output' }), { target: { value: output } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Could not save this bot/);
  expect(onClose).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue(output)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
  expect(request).toHaveBeenCalledTimes(2);
  for (const [, , body] of request.mock.calls) {
    expect(body).toEqual({
      baseRevision: 1, name: saved.name, instructions: saved.instructions, description: saved.description,
      recipe: { ...recipe, output },
    });
  }
  view.unmount();
  render(<BotEditDialog agent={onSaved.mock.calls[0]![0]} client={client} onSaved={onSaved} onClose={onClose} />);
  expect(screen.getByDisplayValue(output)).toBeTruthy();
});

it('never overwrites a newer recipe when the library refreshes during a description edit', async () => {
  const request = vi.fn().mockRejectedValue(new Error('Revision conflict'));
  const client = { ...createChatAgentClient(request), bots: undefined };
  const props = { client, onSaved: vi.fn(), onClose: vi.fn() };
  const view = render(<BotEditDialog agent={recipeBot} {...props} />);
  fireEvent.change(screen.getByRole('textbox', { name: /Description/ }), { target: { value: 'Keep this draft' } });
  const newer = { ...recipeBot, revision: 2, recipe: { ...recipeBot.recipe!, output: 'Another edit' } };
  view.rerender(<BotEditDialog agent={newer} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Could not save this bot/);
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/chat-agents/bot_meeting01', 'PATCH', {
    name: saved.name, instructions: saved.instructions, description: 'Keep this draft', baseRevision: 1,
  });
  expect(screen.getByDisplayValue('Keep this draft')).toBeTruthy();
  expect(props.onClose).not.toHaveBeenCalled();
});
