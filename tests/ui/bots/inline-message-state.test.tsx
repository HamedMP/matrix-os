// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotChatPanel } from '../../../packages/ui/src/chat-agents/bots/BotChatPanel.js';
import { BotRunMessageBody, BotUnassignedMessageBody } from '../../../packages/ui/src/chat-agents/bots/BotMessageBody.js';
import { BotTaskSummarySchema } from '@matrix-os/contracts';
import { ConversationTranscript } from '../../../desktop/src/renderer/src/components/conversation/transcript.js';
import type { ConversationTurnPresentation } from '../../../desktop/src/renderer/src/components/conversation/presentation.js';
import { botTranscriptPlacement, BotTranscriptRunState, BotTranscriptFallback } from '../../../shell/src/components/BotTranscriptState.js';
import { clientFixture, saved } from '../../desktop/chat-agents-fixture.js';
import { ChatAgentsContent } from "../../../packages/ui/src/chat-agents/ChatAgentsContent.js";
import { ChatAgentsWorkspace } from "../../../packages/ui/src/chat-agents/ChatAgentsNavigation.js";
import type { ChatAgentClient } from "../../../packages/ui/src/chat-agents/client.js";
import type { BotConnectionRequest, CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../../contracts/fixtures/canonical-chat.js";

beforeEach(() => { globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver; });

afterEach(cleanup);
const interaction = { interactionId: 'in_abcdefgh', chatId: 'chat_research', agentId: 'bot_research1', taskId: 'task_abcdefgh',
  kind: 'question', blocking: true, status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z', revision: 1,
  payload: { kind: 'question', questions: [{ questionId: 'target', header: 'Target', question: 'Which company?', allowOther: true, secret: false }] } };
const task = { taskId: interaction.taskId, chatId: interaction.chatId, agentId: interaction.agentId,
  runId: 'run_abcdefgh', status: 'waiting_person', revision: 1, updatedAt: '2026-10-05T00:00:00.000Z' };
function clientFor(tasks = [task], requests = [interaction]) {
  return { bots: { directBot: vi.fn(async () => interaction.agentId), tasks: vi.fn(async () => tasks),
    interactions: vi.fn(async () => requests), authority: vi.fn(async () => ({ agentId: interaction.agentId, revision: 1, grants: [], connections: [], routines: [], pendingInteractions: [], memory: { items: [] } })),
    resolve: vi.fn(async () => ({ interaction: { interactionId: interaction.interactionId, status: 'resolved', revision: 2 } })) },
    list: vi.fn(async () => ({ enabled: true, agents: [{ ...saved, id: interaction.agentId,
      recipeRef: { recipeId: 'writing-bot', version: '1' } }] })) };
}
it('keeps question and waiting status in their exact run body, outside the identity header', async () => {
  const client = clientFor();
  render(<BotChatPanel chatId={interaction.chatId} client={client as never}>
    <section aria-label="Transcript"><article data-agent-message-body="run_other"><BotRunMessageBody runIds={['run_other']}/></article>
      <article data-agent-message-body={task.runId}><span>Asking you</span><BotRunMessageBody runIds={[task.runId]}/></article>
      <BotUnassignedMessageBody runIds={[task.runId, 'run_other']}/></section>
  </BotChatPanel>);
  const question = await screen.findByText('Which company?');
  expect(question.closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body')).toBe(task.runId);
  expect(screen.getByText('Waiting for your answer').closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body')).toBe(task.runId);
  expect(document.querySelector('.matrix-bot-chat-header')?.textContent).not.toMatch(/Which company|Waiting for/);
  expect(screen.getAllByText('Which company?')).toHaveLength(1);
  fireEvent.change(screen.getByRole('textbox', { name: 'Answer Target' }), { target: { value: 'Acme' } });
  fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
  await waitFor(() => expect(client.bots.resolve).toHaveBeenCalledWith(interaction.chatId, interaction.interactionId,
    { kind: 'question', baseRevision: 1, structuredAnswers: { target: ['Acme'] } }));
  await waitFor(() => expect(client.bots.interactions.mock.calls.length).toBeGreaterThan(1));
});
it('keeps unanswered legacy requests reachable in a transcript fallback without guessing another run', async () => {
  const { runId: _, ...legacy } = task;
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor([legacy as typeof task]) as never}>
    <section aria-label="Transcript"><article data-agent-message-body="run_other"><BotRunMessageBody runIds={['run_other']}/></article>
      <BotUnassignedMessageBody runIds={['run_other']}/></section>
  </BotChatPanel>);
  const question = await screen.findByText('Which company?');
  expect(question.closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body')).toBe('unassigned');
  expect(within(screen.getByRole('region', { name: 'Transcript' })).getByRole('button', { name: 'Answer' })).toBeTruthy();
});
it('deduplicates only a canonical request with the identical request ID', async () => {
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor() as never}>
    <section aria-label="Transcript"><span>Canonical question</span><BotRunMessageBody runIds={[task.runId]} requestIds={[interaction.interactionId]}/>
      <BotUnassignedMessageBody runIds={[task.runId]}/></section>
  </BotChatPanel>);
  await waitFor(() => expect(screen.getByText('Waiting for your answer')).toBeTruthy());
  expect(screen.queryByText('Which company?')).toBeNull();
});
it('accepts exact run ownership while remaining compatible with older task summaries', () => {
  expect(BotTaskSummarySchema.parse(task).runId).toBe(task.runId);
  const { runId: _, ...legacy } = task;
  expect(BotTaskSummarySchema.parse(legacy).runId).toBeUndefined();
  expect(BotTaskSummarySchema.safeParse({ ...task, runId: 'invented' }).success).toBe(false);
});

it('places Bot state inside the existing Electron turn and keeps unrelated turn bodies clean', async () => {
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor() as never}>
    <ConversationTranscript turns={[{ id: 'turn_other', runIds: ['run_other'], startedAt: 1, endedAt: 2, active: false, work: [] },
      { id: 'turn_abcdefgh', runIds: [task.runId], startedAt: 3, endedAt: 4, active: false, work: [],
        final: { kind: 'message', id: 'msg_abcdefgh', role: 'assistant', phase: 'final', markdown: 'I need your answer.', copyText: 'I need your answer.', timestamp: 4 } }]} callbacks={{ copyText: vi.fn() }}/>
  </BotChatPanel>);
  const question = await screen.findByText('Which company?');
  expect(question.closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body')).toBe('turn_abcdefgh');
  expect(question.closest('[data-slot="message-scroller-content"]')).toBeTruthy();
  expect(document.querySelector('[data-agent-message-body="turn_other"]')?.textContent).not.toMatch(/Which company|Waiting/);
});
it('places Web state once after the last row of its canonical run, including a tool-only turn', async () => {
 const messages = [{ id: 'tool_a', role: 'system' as const, content: 'Asking you', tool: 'interaction.create', requestId: task.runId, timestamp: 3 },
   { id: 'reply_a', role: 'assistant' as const, content: 'I need your answer.', requestId: task.runId, timestamp: 4 }];
 const groups = [{ type: 'tool_group' as const, messages: [messages[0]!] }, { type: 'message' as const, message: messages[1]! }];
 render(<BotChatPanel chatId={interaction.chatId} client={clientFor() as never}>
   <section aria-label="Transcript">{groups.map((group, index) => <div key={index} data-row={index}><BotTranscriptRunState placement={botTranscriptPlacement(groups)} index={index}/></div>)}
   <BotTranscriptFallback placement={botTranscriptPlacement(groups)}/></section>
 </BotChatPanel>);
 const question = await screen.findByText('Which company?');
 expect(question.closest('[data-row]')?.getAttribute('data-row')).toBe('1');
 expect(screen.getAllByText('Which company?')).toHaveLength(1);
});
it('continues the same task in its new run after a confirmed answer and drops the old pending card', async () => {
  const client = clientFor();
  let releaseTaskRefresh!: () => void;
  const taskRefreshGate = new Promise<void>(resolve => { releaseTaskRefresh = resolve; });
  client.bots.interactions.mockResolvedValueOnce([interaction]).mockResolvedValue([]);
  client.bots.tasks.mockResolvedValueOnce([task]).mockImplementation(async () => {
    await taskRefreshGate;
    return [{ ...task, runId: 'run_continued', status: 'running', revision: 2,
      updatedAt: '2026-10-05T00:00:01.000Z' }];
  });
  render(<BotChatPanel chatId={interaction.chatId} client={client as never}>
    <article data-agent-message-body={task.runId}><BotRunMessageBody runIds={[task.runId]}/></article>
    <article data-agent-message-body="run_continued"><BotRunMessageBody runIds={['run_continued']}/></article>
    <BotUnassignedMessageBody runIds={[task.runId, 'run_continued']}/>
  </BotChatPanel>);
  try {
    fireEvent.change(await screen.findByRole('textbox', { name: 'Answer Target' }), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull());
    await waitFor(() => expect(client.bots.tasks).toHaveBeenCalledTimes(2));
    // Resolving the question hides its action before the authoritative task read
    // confirms the resumed run. Preserve the last known wait during that read.
    expect(screen.getByText('Waiting for your answer').closest('[data-agent-message-body]')
      ?.getAttribute('data-agent-message-body')).toBe(task.runId);
    releaseTaskRefresh();
    await waitFor(() => expect(screen.queryByText('Waiting for your answer')).toBeNull());
    expect(screen.queryByText('Working')).toBeNull();
    expect(document.querySelector('[data-bot-message-state]')).toBeNull();
  } finally { releaseTaskRefresh(); }
});
it('keeps independent permission approvals actionable when an identical question is represented canonically', async () => {
  const approval = { ...interaction, interactionId: 'in_approval1', kind: 'approval', payload: { kind: 'approval', tool: 'gmail.send',
    argsDigest: 'a'.repeat(64), audience: 'direct', preview: 'Send the brief', policyRevision: 1 } };
  const client = clientFor([task], [interaction, approval as typeof interaction]);
  render(<BotChatPanel chatId={interaction.chatId} client={client as never}>
    <article data-agent-message-body={task.runId}><BotRunMessageBody runIds={[task.runId]} requestIds={[interaction.interactionId]}/></article>
    <BotUnassignedMessageBody runIds={[task.runId]}/>
  </BotChatPanel>);
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(client.bots.resolve).toHaveBeenCalledWith(interaction.chatId, approval.interactionId,
    { kind: 'approval', baseRevision: 1, decision: 'approve' }));
  expect(screen.queryByText('Which company?')).toBeNull();
});
it('keeps reopened pending questions reachable while a failed status refresh disables actions', async () => {
 const client = clientFor();
 client.bots.interactions.mockResolvedValueOnce([interaction]).mockRejectedValue(new Error('private connection error'));
 const content = <article data-agent-message-body={task.runId}><BotRunMessageBody runIds={[task.runId]}/></article>;
 const view = render(<BotChatPanel chatId={interaction.chatId} client={client as never} refreshKey={0}>{content}</BotChatPanel>);
 await screen.findByRole('button', { name: 'Answer' });
 view.rerender(<BotChatPanel chatId={interaction.chatId} client={client as never} refreshKey={1}>{content}</BotChatPanel>);
 await screen.findByRole('alert');
 expect(screen.getByText('Which company?').closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body')).toBe(task.runId);
 expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
 expect(screen.getByRole('alert').textContent).not.toMatch(/private|connection error/);
});

it("retains unanswered legacy questions after an older canonical input is resolved", async () => {
  const { runId: _, ...legacy } = task;
  const messages = [{ id: "input_saved", role: "system" as const, content: "Saved input", timestamp: 4,
    metadata: { canonicalInput: { requestId: interaction.interactionId, pending: false, submitted: true, resolved: true } } }];
  const placement = botTranscriptPlacement(messages.map(message => ({ type: "message" as const, message })));
  expect(placement.requestIds).toEqual([]);
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor([legacy as typeof task]) as never}>
    <section aria-label="Transcript"><BotTranscriptFallback placement={placement}/></section>
  </BotChatPanel>);
  expect(await screen.findByRole("button", { name: "Answer" })).toBeTruthy();
});
it("avoids a duplicate pending native request in the legacy transcript fallback", async () => {
  const { runId: _, ...legacy } = task;
  const messages = [{ id: "input_saved", role: "system" as const, content: "Saved input", timestamp: 4,
    metadata: { canonicalInput: { requestId: interaction.interactionId, pending: true, submitted: false, resolved: false } } }];
  const placement = botTranscriptPlacement(messages.map(message => ({ type: "message" as const, message })));
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor([legacy as typeof task]) as never}>
    <section aria-label="Transcript"><span>Native request</span><BotTranscriptFallback placement={placement}/></section>
  </BotChatPanel>);
  await screen.findByText("Waiting for your answer");
  expect(screen.queryByText("Which company?")).toBeNull();
});

it.each([
  { expandedByDefault: true, timeline: false, active: false },
  { expandedByDefault: false, timeline: false, active: false },
  { expandedByDefault: true, timeline: true, active: false },
  { expandedByDefault: false, timeline: true, active: false },
  { expandedByDefault: false, timeline: false, active: true },
  { expandedByDefault: false, timeline: true, active: true },
])('keeps one actionable legacy question across toggles ($expandedByDefault, timeline=$timeline, active=$active)', async ({ expandedByDefault, timeline, active }) => {
  const { runId: _, ...legacy } = task;
  const request: ConversationTurnPresentation['work'][number] = {
    kind: 'request', id: 'native_question', phase: 'commentary', requestKind: 'input',
    requestId: interaction.interactionId, state: 'waiting', label: 'Target', timestamp: 4,
    input: { id: 'native_question', requestId: interaction.interactionId, runId: task.runId, title: 'Native question',
      pending: true, submitted: false, resolved: false, timestamp: 4, questions: interaction.payload.questions },
  };
  const turn: ConversationTurnPresentation = {
    id: 'turn_legacy', runIds: [task.runId], startedAt: 3, endedAt: 1003, active,
    expandedByDefault, work: [request], ...(timeline ? { timeline: [{ kind: 'work', item: request }] } : {}),
  };
  const approval = { ...interaction, interactionId: 'in_approval1', kind: 'approval', payload: { kind: 'approval', tool: 'gmail.send',
    argsDigest: 'a'.repeat(64), audience: 'direct', preview: 'Send the brief', policyRevision: 1 } };
  const client = clientFor([legacy as typeof task], [interaction, approval as typeof interaction]);
  render(<BotChatPanel chatId={interaction.chatId} client={client as never}>
    <ConversationTranscript turns={[turn]} callbacks={{ copyText: vi.fn(), submitInput: vi.fn(async () => true) }}/>
  </BotChatPanel>);
  await screen.findByText('Waiting for your answer');
  const assertSingleQuestion = (expanded: boolean) => {
    expect(screen.getAllByText('Which company?')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^(Answer|Submit answer)$/ })).toHaveLength(1);
    expect(screen.getByText('Which company?').closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body'))
      .toBe(expanded ? turn.id : 'unassigned');
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
  };
  if (active) {
    assertSingleQuestion(true);
    expect(screen.queryByRole('button', { name: /Worked for/ })).toBeNull();
    return;
  }
  assertSingleQuestion(expandedByDefault);
  fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }));
  assertSingleQuestion(!expandedByDefault);
  fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }));
  assertSingleQuestion(expandedByDefault);
});

it.each([false, true])('deduplicates a visible final input only while unresolved (resolved=$resolved)', async resolved => {
  const { runId: _, ...legacy } = task;
  const turn: ConversationTurnPresentation = {
    id: 'turn_final_input', runIds: [task.runId], startedAt: 3, endedAt: 1003, active: false, work: [],
    final: { kind: 'request', id: 'native_final', phase: 'final', requestKind: 'input',
      requestId: interaction.interactionId, state: resolved ? 'resolved' : 'waiting', label: 'Target', timestamp: 4,
      input: { id: 'native_final', requestId: interaction.interactionId, runId: task.runId, title: 'Native question',
        pending: !resolved, submitted: resolved, resolved, timestamp: 4, questions: interaction.payload.questions } },
  };
  render(<BotChatPanel chatId={interaction.chatId} client={clientFor([legacy as typeof task]) as never}>
    <ConversationTranscript turns={[turn]} callbacks={{ copyText: vi.fn(), submitInput: vi.fn(async () => true) }}/>
  </BotChatPanel>);
  await screen.findByText('Waiting for your answer');
  expect(screen.getAllByText('Which company?')).toHaveLength(1);
  expect(screen.getByText('Which company?').closest('[data-agent-message-body]')?.getAttribute('data-agent-message-body'))
    .toBe(resolved ? 'unassigned' : turn.id);
});

function settingsDetail(patch: { name?: string; instructions?: string }) {
  return { record: { chat: { id: task.chatId, ownerScope: { type: "personal", ownerId: "owner" }, lifecycle: "active" } },
    messages: [{ id: "msg_owner", chatId: task.chatId, actorId: "owner", role: "user", state: "committed" }],
    turns: [{ id: "cturn_test", inputMessageId: "msg_owner", chatId: task.chatId }],
    runs: [{ id: task.runId, chatId: task.chatId, driverKind: "matrix_bot", instanceId: "matrix_bot_default", status: "completed", turnId: "cturn_test" }],
    activities: [{ type: "bot.draft.proposed", chatId: task.chatId, runId: task.runId, sessionId: task.agentId, proposalId: "proposal_test", baseDraftRevision: 1, patch }] };
}

it("opens a model-suggested change in the existing direct Chat, then saves only on the owner's click", async () => {
  const base = clientFor([], []);
  const patch = { instructions: "Review the patch and cite the changed file." };
  const detail = settingsDetail(patch);
  const client = { ...base, update: vi.fn(async () => ({ ...saved, id: task.agentId, revision: 2, ...patch })),
    setupChat: { detail: vi.fn(async () => detail), create: vi.fn(), admitTurn: vi.fn() } };
  render(<BotChatPanel chatId={task.chatId} client={client as never} settingsRunId={task.runId}>
    <BotRunMessageBody runIds={[task.runId]}/>
  </BotChatPanel>);
  expect(await screen.findByText(patch.instructions)).toBeTruthy();
  expect(client.update).not.toHaveBeenCalled();
  expect(client.setupChat.create).not.toHaveBeenCalled();
  expect(client.setupChat.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(client.update).toHaveBeenCalledExactlyOnceWith(task.agentId, { ...patch, baseRevision: 1 }));
  await screen.findByText("Agent settings match this suggestion.");
});

it("refuses a saved suggestion if the direct Chat binding changed before the owner clicked", async () => {
  const base = clientFor([], []);
  const detail = settingsDetail({ name: "Reviewer" });
  const client = { ...base, update: vi.fn(), setupChat: { detail: vi.fn(async () => detail) } };
  render(<BotChatPanel chatId={task.chatId} client={client as never} settingsRunId={task.runId}><BotRunMessageBody runIds={[task.runId]}/></BotChatPanel>);
  const save = await screen.findByRole("button", { name: "Save changes" });
  base.bots.directBot.mockResolvedValue("bot_other123");
  fireEvent.click(save);
  await screen.findByText(/Could not confirm these changes/);
  expect(client.update).not.toHaveBeenCalled();
});

function connectionFixture({ inputActor = "user_fixture", sessionId = saved.id, resource = { kind: "integration", service: "gmail" } as BotConnectionRequest } = {}) {
  const { snapshot } = createCanonicalChatFixture("completed");
  const { project: _project, ...chat } = snapshot.chat;
  const run = { ...snapshot.runs[0]!, driverKind: "matrix_bot" as const, instanceId: "matrix_bot_default" };
  const request = { id: "activity_connect", type: "bot.connection.requested", chatId: chat.id, runId: run.id,
    occurredAt: run.createdAt, sessionId, baseDraftRevision: saved.revision, proposalId: "request_connect", resource } satisfies CanonicalChatDetailResponse["activities"][number];
  const detail: CanonicalChatDetailResponse = { record: { chat }, runs: [run], turns: snapshot.turns,
    messages: [{ ...snapshot.messages[0]!, actorId: inputActor }], activities: [request] };
  const base = clientFixture();
  base.list.mockResolvedValue({ enabled: true, agents: [saved] });
  base.integrations.mockResolvedValue([]);
  const fetchDetail = vi.fn(async () => detail);
  const mcpServers = vi.fn<NonNullable<ChatAgentClient["mcpServers"]>>().mockResolvedValue([]);
  const client = { ...base, mcpServers, setupChat: { detail: fetchDetail }, bots: {} } as unknown as ChatAgentClient;
  const open = vi.fn();
  const props = { client, chatId: chat.id, directBotId: saved.id, connectionRunId: run.id, onOpenResourceSettings: open };
  return { ...base, props, runId: run.id, fetchDetail, open, mcpServers };
}

it("opens Settings only after an owner click, then reads live account state in the originating Bot run", async () => {
  const f = connectionFixture();
  render(<BotChatPanel {...f.props}>
    <div aria-label="Other turn"><BotRunMessageBody runIds={["run_other"]}/></div>
    <div aria-label="Owner request"><BotRunMessageBody runIds={[f.runId]}/></div>
  </BotChatPanel>);
  const actionable = within(screen.getByLabelText("Owner request"));
  const connect = await actionable.findByRole("button", { name: /connect gmail/i });
  expect(within(screen.getByLabelText("Other turn")).queryByText(/gmail/i)).toBeNull();
  expect(f.open).not.toHaveBeenCalled();
  fireEvent.click(connect);
  expect(f.open).toHaveBeenCalledExactlyOnceWith("integrations");
  f.integrations.mockResolvedValue([{ service: "gmail", account_label: "Work", account_email: null, status: "active" }]);
  fireEvent.focus(window);
  await actionable.findByText(/connected/i);
  expect(f.update).not.toHaveBeenCalled();
});

it("opens the existing read-only Apps panel from the saved Agent's connection action", async () => {
  const f = connectionFixture({ resource: { kind: "integration", service: "slack" } });
  const agent = { ...saved, recipeRef: { recipeId: "custom", version: "1" } };
  f.list.mockResolvedValue({ enabled: true, agents: [agent] });
  const catalog = await f.recipeCatalog();
  f.recipeCatalog.mockResolvedValue({ ...catalog, services: [{ id: "slack", name: "Slack" }] });
  f.integrations.mockResolvedValue([{ service: "slack", account_label: "QA", account_email: null, status: "active" }]);
  const client = { ...f.props.client, bots: { ...f.props.client.bots!,
    authority: vi.fn(async () => ({ grants: [], connections: [], memory: { items: [] }, routines: [], pendingInteractions: [] })),
    interactions: vi.fn(async () => []), tasks: vi.fn(async () => []), recipes: vi.fn(async () => []),
  } } satisfies ChatAgentClient;
  render(<ChatAgentsWorkspace><ChatAgentsContent client={client} scopeKey="dev" hostedChrome>
    <BotChatPanel {...f.props} client={client}><BotRunMessageBody runIds={[f.runId]} /></BotChatPanel>
  </ChatAgentsContent></ChatAgentsWorkspace>);

  fireEvent.click(await screen.findByRole("button", { name: "Choose for this Agent" }));
  const editor = within(await screen.findByRole("region", { name: "Edit Agent" }));
  const apps = within(await editor.findByRole("region", { name: "Bot apps" }));
  await apps.findByText("No app access recorded.");
  expect(apps.queryByRole("button", { name: /^Assign / })).toBeNull();
  expect(f.open).not.toHaveBeenCalled();
  expect(f.update).not.toHaveBeenCalled();
});

it.each([{ inputActor: "another_owner" }, { sessionId: "bot_other" }])("ignores a connection activity with the wrong owner or Bot (%o)", async options => {
  const f = connectionFixture(options);
  render(<BotChatPanel {...f.props}><BotRunMessageBody runIds={[f.runId]}/></BotChatPanel>);
  await waitFor(() => expect(f.fetchDetail).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: /connect gmail/i })).toBeNull();
  expect(f.integrations).not.toHaveBeenCalled();
  expect(f.open).not.toHaveBeenCalled();
});

it("updates the saved reply when Settings publishes an account change in the same window", async () => {
  const f = connectionFixture();
  let onChange: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const view = render(<BotChatPanel {...f.props} subscribeToConnectionChanges={refresh => { onChange = refresh; return unsubscribe; }}>
    <BotRunMessageBody runIds={[f.runId]}/>
  </BotChatPanel>);
  await screen.findByRole("button", { name: /connect gmail/i });
  f.integrations.mockResolvedValue([{ service: "gmail", account_label: "Personal", account_email: null, status: "active" }]);
  act(() => onChange?.());
  await screen.findByText("Gmail is connected to Matrix.");
  f.integrations.mockRejectedValueOnce(new Error("unavailable"));
  act(() => onChange?.());
  await screen.findByText("Connection status could not be verified.");
  expect(screen.queryByText("Gmail is connected to Matrix.")).toBeNull();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("opens MCP Settings and reads back the one named ready server on return", async () => {
  const f = connectionFixture({ resource: { kind: "mcp", name: "Engineering docs" } });
  render(<BotChatPanel {...f.props}><BotRunMessageBody runIds={[f.runId]}/></BotChatPanel>);
  const open = await screen.findByRole("button", { name: /open mcp settings/i });
  await waitFor(() => expect(open).toHaveProperty("disabled", false));
  fireEvent.click(open);
  expect(f.open).toHaveBeenCalledExactlyOnceWith("mcp");
  f.mcpServers.mockResolvedValue([{ id: "docs", name: "Engineering docs", enabled: true, status: "ready" }]);
  fireEvent.focus(window);
  await screen.findByText("Engineering docs is ready on this computer.");
  expect(f.integrations).not.toHaveBeenCalled();
  expect(f.update).not.toHaveBeenCalled();
});

it("does not let a result from an earlier Chat survive a Chat switch", async () => {
  const f = connectionFixture();
  const body = <BotRunMessageBody runIds={[f.runId]}/>;
  const view = render(<BotChatPanel {...f.props}>{body}</BotChatPanel>);
  await screen.findByRole("button", { name: /connect gmail/i });
  view.rerender(<BotChatPanel {...f.props} chatId="chat_other">{body}</BotChatPanel>);
  await waitFor(() => expect(f.fetchDetail).toHaveBeenLastCalledWith("chat_other"));
  expect(screen.queryByRole("button", { name: /connect gmail/i })).toBeNull();
  expect(f.open).not.toHaveBeenCalled();
});

it("keeps Slack review-policy proposals unavailable on a runtime without the policy writer", async () => {
  const f = connectionFixture();
  const detail = await f.fetchDetail();
  const activity = detail.activities[0];
  if (activity?.type !== "bot.connection.requested") throw new Error("Expected the direct Chat fixture activity");
  const { id, chatId, runId, occurredAt, sessionId, baseDraftRevision, proposalId } = activity;
  const slackReviewPolicy = "Review follow-ups in the linked Slack thread and answer in this Chat.";
  detail.activities = [{ id, chatId, runId, occurredAt, type: "bot.draft.proposed",
    sessionId, baseDraftRevision, proposalId, patch: { slackReviewPolicy } }];
  f.fetchDetail.mockClear();
  render(<BotChatPanel {...f.props} connectionRunId={undefined} settingsRunId={f.runId}>
    <BotRunMessageBody runIds={[f.runId]}/>
  </BotChatPanel>);
  await waitFor(() => expect(f.fetchDetail).toHaveBeenCalledWith(chatId));
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  expect(screen.queryByText(slackReviewPolicy)).toBeNull();
  expect(f.update).not.toHaveBeenCalled();
});

it("lets the owner choose an approved Slack route from the saved Agent's connection action", async () => {
  const f = connectionFixture({ resource: { kind: "integration", service: "slack" } });
  const agent = { ...saved, recipeRef: { recipeId: "custom", version: "1" } };
  f.list.mockResolvedValue({ enabled: true, agents: [agent] });
  const catalog = await f.recipeCatalog();
  f.recipeCatalog.mockResolvedValue({ ...catalog, services: [{ id: "slack", name: "Slack" }] });
  f.integrations.mockResolvedValue([{ service: "slack", account_label: "QA", account_email: null, status: "active" }]);
  const candidate = { id: `source_${"a".repeat(48)}`, kind: "slack_channel" as const, routeKind: "summary" as const, label: "#approved · Summarize new messages" };
  const savedGrant = { ...candidate, id: `rgr_${"a".repeat(32)}`, revision: 1 };
  const resourceGrants = {
    list: vi.fn().mockResolvedValueOnce({ candidates: [candidate], grants: [] }).mockResolvedValue({ candidates: [], grants: [savedGrant] }),
    grant: vi.fn().mockResolvedValue({ grant: savedGrant }),
    revoke: vi.fn(),
  };
  const client = { ...f.props.client, bots: { ...f.props.client.bots!, resourceGrants,
    authority: vi.fn(async () => ({ grants: [], connections: [], memory: { items: [] }, routines: [], pendingInteractions: [] })),
    interactions: vi.fn(async () => []), tasks: vi.fn(async () => []), recipes: vi.fn(async () => []),
  } } satisfies ChatAgentClient;
  render(<ChatAgentsWorkspace><ChatAgentsContent client={client} scopeKey="dev" hostedChrome>
    <BotChatPanel {...f.props} client={client}><BotRunMessageBody runIds={[f.runId]} /></BotChatPanel>
  </ChatAgentsContent></ChatAgentsWorkspace>);

  fireEvent.click(await screen.findByRole("button", { name: "Choose for this Agent" }));
  const editor = within(await screen.findByRole("region", { name: "Edit Agent" }));
  const assign = await editor.findByRole("button", { name: "Assign #approved · Summarize new messages to this Agent" });
  expect(resourceGrants.grant).not.toHaveBeenCalled();
  fireEvent.click(assign);
  await editor.findByText("#approved · Summarize new messages · Results in this Agent’s private Chat");
  expect(resourceGrants.grant).toHaveBeenCalledExactlyOnceWith(agent.id, candidate.id);
  expect(f.open).not.toHaveBeenCalled();
  expect(f.update).not.toHaveBeenCalled();
});

it.each([false, true])("shows the exact Slack review policy and waits for owner Save (already saved: %s)", async alreadySaved => {
  const f = connectionFixture();
  const detail = await f.fetchDetail();
  const activity = detail.activities[0];
  if (activity?.type !== "bot.connection.requested") throw new Error("Expected the direct Chat fixture activity");
  const { id, chatId, runId, occurredAt, sessionId, baseDraftRevision, proposalId } = activity;
  const slackReviewPolicy = "Review follow-ups in the linked Slack thread and answer in this Chat.";
  detail.activities = [{ id, chatId, runId, occurredAt, type: "bot.draft.proposed",
    sessionId, baseDraftRevision, proposalId, patch: { slackReviewPolicy } }];
  const client = {
    ...f.props.client,
    bots: { ...f.props.client.bots, directBot: vi.fn(async () => saved.id) },
  } as ChatAgentClient;
  if (alreadySaved) {
    const current = { ...saved, slackReviewPolicy };
    f.list.mockResolvedValue({ enabled: true, agents: [current] });
  }
  const updated = { ...saved, revision: saved.revision + 1, slackReviewPolicy };
  f.update.mockResolvedValue(updated);
  render(<BotChatPanel {...f.props} client={client} connectionRunId={undefined} settingsRunId={f.runId}>
    <BotRunMessageBody runIds={[f.runId]}/>
  </BotChatPanel>);
  const save = await screen.findByRole("button", { name: "Save changes" });
  expect(screen.getByText(slackReviewPolicy)).toBeTruthy();
  expect(f.update).not.toHaveBeenCalled();
  fireEvent.click(save);
  await waitFor(() => expect(f.update).toHaveBeenCalledExactlyOnceWith(saved.id, { baseRevision: saved.revision, slackReviewPolicy }));
});
