// @vitest-environment jsdom
import React from "react";
import { CanonicalCreateChatTurnRequestSchema } from "@matrix-os/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatApp } from "../../shell/src/components/ChatApp.js";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import { saved } from "../desktop/chat-agents-fixture";
import type { ChatAgentClient } from "../../packages/ui/src/chat-agents/client";

vi.mock("@clerk/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/nextjs")>()),
  useOrganization: () => ({ organization: null }),
  useAuth: () => ({userId:null,sessionId:null}),
}));

const agent = { kind: "agent" as const, id: "bot_meeting01", label: "Meeting helper" };
const source = { kind: "chat" as const, id: "chat_notes", label: "Meeting notes" };
const botDefinition = { ...saved, id: agent.id, name: agent.label, recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" } };
let client: ChatAgentClient;
beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(createCanonicalProviderCatalogFixture())));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  client = {
    list: vi.fn(async () => ({ enabled: true, agents: [] })),
    search: vi.fn(async () => ({ enabled: true, resources: [agent, source] })),
    catalog: vi.fn(), create: vi.fn(), update: vi.fn(), preview: vi.fn(),
  };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const base = {
  messages: [{ id: "msg_original", role: "user" as const, content: "Original Chat text", timestamp: 1000 }],
  sessionId: "chat_original", busy: false, connected: true, conversations: [],
  onNewChat: vi.fn(), onSwitchConversation: vi.fn(),
};
it("refuses an Agent mention without Bot navigation and preserves the ordinary draft", async () => {
  const submit = vi.fn(async () => false);
  render(<ChatApp {...base} onSubmit={submit} agentClient={client} />);
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).disabled).toBe(false));
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "@mee" } });
  fireEvent.click(await screen.findByRole("option", { name: /Meeting helper/ }));
  expect(submit).not.toHaveBeenCalled();
  await screen.findByText("Could not open this bot’s Chat. Your draft is preserved. Try again.");
  expect((editor as HTMLTextAreaElement).value).toBe("@mee");
  expect(screen.queryByRole("button", { name: "Remove Meeting helper" })).toBeNull();
  fireEvent.change(editor, { target: { value: "Prepare the meeting" } });
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submit).toHaveBeenCalled());
  expect(submit.mock.calls[0]![2]).toMatchObject({ permissionMode: "supervised", instanceId: "codex_fixture" });
  expect(submit.mock.calls[0]![2]?.resources).toBeUndefined();
  expect(CanonicalCreateChatTurnRequestSchema.shape.clientRequestId.safeParse(submit.mock.calls[0]![2]?.clientRequestId).success).toBe(true);
  expect(submit.mock.calls[0]![2]?.onAccepted).toEqual(expect.any(Function));
  expect((editor as HTMLTextAreaElement).value).toBe("Prepare the meeting");
  expect(screen.getByText("Original Chat text")).toBeTruthy();
  act(() => { submit.mock.calls[0]![2]?.onAccepted?.(); });
  expect((editor as HTMLTextAreaElement).value).toBe("");
});
it("preserves text and selected references across Chat switches", async () => {
  const submit = vi.fn(async () => true);
  const { rerender } = render(<ChatApp {...base} onSubmit={submit} agentClient={client} />);
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "@mee" } });
  fireEvent.click(await screen.findByRole("option", { name: /Meeting notes/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "Keep this draft" } });
  rerender(<ChatApp {...base} sessionId="chat_other" onSubmit={submit} agentClient={client} />);
  expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove Meeting notes" })).toBeNull();
  rerender(<ChatApp {...base} onSubmit={submit} agentClient={client} />);
  expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).value).toBe("Keep this draft");
  expect(screen.getByRole("button", { name: "Remove Meeting notes" })).toBeTruthy();
});
it("queues a referenced request while the current Chat is busy", async () => {
  const submit = vi.fn(async () => true);
  render(<ChatApp {...base} busy onSubmit={submit} agentClient={client} />);
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "@mee" } });
  fireEvent.click(await screen.findByRole("option", { name: /Meeting notes/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "Continue with these notes" } });
  fireEvent.click(screen.getByRole("button", { name: "Queue next" }));
  await waitFor(() => expect(submit).toHaveBeenCalled());
  expect(submit.mock.calls[0]![2]).toMatchObject({ resources: [source] });
});
it("keeps a queued request visible when cancellation fails", async () => {
  const cancel = vi.fn(async () => false);
  render(<ChatApp {...base} onSubmit={vi.fn()} agentClient={client} queuedTurns={[{
    id: "cqturn_notes", chatId: base.sessionId, clientRequestId: "req_notes", position: 1,
    parts: [{ type: "text", text: "Use the meeting notes" }], selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
    interactionMode: "default", permissionMode: "full_access", createdAt: "2026-09-10T00:00:00.000Z", updatedAt: "2026-09-10T00:00:00.000Z",
  }]} onCancelQueuedTurn={cancel} />);
  fireEvent.click(screen.getByRole("button", { name: "Cancel Use the meeting notes" }));
  await screen.findByText("Queued request could not be cancelled. Try again.");
  expect(screen.getByText("Use the meeting notes")).toBeTruthy();
});
it("does not show the new picker when the feature switch is off", async () => {
  vi.mocked(client.list).mockResolvedValue({ enabled: false, agents: [] });
  vi.mocked(client.search).mockResolvedValue({ enabled: false, resources: [] });
  render(<ChatApp {...base} onSubmit={vi.fn()} agentClient={client} />);
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "@mee" } });
  await waitFor(() => expect(client.search).toHaveBeenCalled());
  expect(screen.queryByRole("listbox", { name: "Agents and Chat context" })).toBeNull();
});
it("supports choosing a Chat context reference from the keyboard", async () => {
  vi.mocked(client.search).mockResolvedValue({ enabled: true, resources: [source] });
  render(<ChatApp {...base} onSubmit={vi.fn()} agentClient={client} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  await waitFor(() => expect((editor as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(editor, { target: { value: "@mee" } });
  const option = await screen.findByRole("option", { name: /Meeting notes/ });
  fireEvent.keyDown(editor, { key: "ArrowDown" });
  expect(document.activeElement).toBe(option);
  fireEvent.click(option);
  expect(document.activeElement).toBe(editor);
});

it.each(["chat", "agent"] as const)("keeps a long %s label inspectable with its appropriate entry behavior", async (kind) => {
  const long = { kind, id: kind === "chat" ? "chat_long" : "bot_longlabel", label: "A".repeat(kind === "chat" ? 200 : 80) };
  vi.mocked(client.search).mockResolvedValue({ enabled: true, resources: [long] });
  render(<ChatApp {...base} onSubmit={vi.fn()} agentClient={client} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  await waitFor(() => expect((editor as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(editor, { target: { value: "@A" } });
  const option = await screen.findByRole("option", { name: long.label });
  expect(screen.getByTitle(long.label)).toBeTruthy();
  fireEvent.click(option);
  if (kind === "agent") {
    await screen.findByText("Could not open this bot’s Chat. Your draft is preserved. Try again.");
    expect((editor as HTMLTextAreaElement).value).toBe("@A");
    expect(screen.queryByRole("button", { name: `Remove ${long.label}` })).toBeNull();
    return;
  }
  expect(screen.getAllByTitle(long.label).length).toBeGreaterThan(0);
  const remove = screen.getByRole("button", { name: `Remove ${long.label}` });
  fireEvent.click(remove);
  expect(screen.queryByRole("button", { name: `Remove ${long.label}` })).toBeNull();
  expect(document.activeElement).toBe(editor);
});

it("starts a fresh New Chat after abandoning a draft with references", async () => {
  const submit = vi.fn(async () => false);
  function Workspace() {
    const [sessionId, setSessionId] = React.useState<string | undefined>(undefined);
    return <ChatApp {...base} sessionId={sessionId} onSubmit={submit} agentClient={client}
      conversations={[{ id: "chat_original", title: "Saved Chat", preview: "", messageCount: 1, updatedAt: 1000 }]}
      onNewChat={() => setSessionId(undefined)} onSwitchConversation={setSessionId} />;
  }
  render(<Workspace />);
  const editor = () => screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor().disabled).toBe(false));
  fireEvent.change(editor(), { target: { value: "@mee" } });
  fireEvent.click(await screen.findByRole("option", { name: /Meeting notes/ }));
  fireEvent.change(editor(), { target: { value: "Abandoned new Chat" } });
  fireEvent.click(screen.getByRole("button", { name: "Saved Chat" }));
  fireEvent.change(editor(), { target: { value: "Saved Chat draft" } });
  fireEvent.click(screen.getByTitle("New chat"));
  expect(editor().value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove Meeting notes" })).toBeNull();
  fireEvent.change(editor(), { target: { value: "Another abandoned draft" } });
  fireEvent.click(screen.getByTitle("New chat"));
  expect(editor().value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Saved Chat" }));
  expect(editor().value).toBe("Saved Chat draft");
});

it("keeps the first website recipe handoff and rejected new Chat draft until explicitly replaced", async () => {
  const submit = vi.fn(async () => false);
  function Workspace() {
    const [draft, setDraft] = React.useState<{ id: number; text: string; resources: typeof source[] } | null>({
      id: 1, text: "Website recipe handoff", resources: [source],
    });
    return <ChatApp {...base} sessionId={undefined} messages={[]} onSubmit={submit} agentClient={client}
      composerDraftRequest={draft} onComposerDraftConsumed={() => setDraft(null)} />;
  }
  render(<Workspace />);
  const editor = () => screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor().disabled).toBe(false));
  expect(editor().value).toBe("Website recipe handoff");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  await waitFor(() => expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false));
  expect(editor().value).toBe("Website recipe handoff");
  expect(screen.getByRole("button", { name: "Remove Meeting notes" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1]![2]?.clientRequestId).toBe(submit.mock.calls[0]![2]?.clientRequestId);
  fireEvent.click(screen.getByTitle("New chat"));
  expect(editor().value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove Meeting notes" })).toBeNull();
});

it("preserves the existing text-only busy composer behavior without treating text as new reference work", async () => {
  const submit = vi.fn();
  render(<ChatApp {...base} busy onSubmit={submit} agentClient={client} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  await waitFor(() => expect((editor as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(editor, { target: { value: "Ordinary text while running" } });
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Queue next" })).toBeNull();
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(submit).not.toHaveBeenCalled();
  expect((editor as HTMLTextAreaElement).value).toBe("Ordinary text while running");
});

it("resets optional Full access when a website handoff replaces a draft with the same Agent", async () => {
  const submit = vi.fn(async () => false);
  function Workspace() {
    const [draft, setDraft] = React.useState<{ id: number; text: string; resources: typeof agent[] } | null>({
      id: 1, text: "First recipe", resources: [agent],
    });
    return <>
      <button onClick={() => setDraft({ id: 2, text: "Replacement recipe", resources: [agent] })}>Replace recipe</button>
      <ChatApp {...base} sessionId={undefined} messages={[]} onSubmit={submit} agentClient={client}
        composerDraftRequest={draft} onComposerDraftConsumed={() => setDraft(null)} />
    </>;
  }
  render(<Workspace />);
  const editor = () => screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor().disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  fireEvent.change(editor(), { target: { value: "First recipe with my details" } });
  expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Replace recipe" }));
  expect(editor().value).toBe("Replacement recipe");
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith("Replacement recipe", undefined,
    expect.objectContaining({ permissionMode: "supervised" })));
});


it("preserves a drive draft on an unsupported route and sends its exact typed reference when the catalog supports it",async()=>{
 const ref={kind:"organization_drive" as const,id:"00000000-0000-4000-8000-000000000001",label:"Authority",drive:{kind:"drive" as const,organizationId:"org_company",scopeId:"00000000-0000-4000-8000-000000000001"}};
 const submit=vi.fn(async()=>false),draft={id:999,text:"Summarize the plan",resources:[ref]};
 const view=render(<ChatApp {...base} onSubmit={submit} agentClient={client} composerDraftRequest={draft}/>);
 await screen.findByRole("button",{name:"Remove Authority"});expect((screen.getByRole("button",{name:"Send"}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.keyDown(screen.getByRole("textbox",{name:"Message chat"}),{key:"Enter"});expect(submit).not.toHaveBeenCalled();
 view.unmount();
 const catalog=createCanonicalProviderCatalogFixture();catalog.instances[0]!.supports.resources.push("organization_drive");
 vi.stubGlobal("fetch",vi.fn(async()=>Response.json(catalog)));
 render(<ChatApp {...base} onSubmit={submit} agentClient={client} composerDraftRequest={draft}/>);
 await waitFor(()=>expect((screen.getByRole("button",{name:"Send"}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByRole("button",{name:"Send"}));await waitFor(()=>expect(submit).toHaveBeenCalled());expect(submit.mock.calls[0]![2]).toMatchObject({resources:[ref]});
 expect(screen.getByRole("button",{name:"Remove Authority"})).toBeTruthy();
});

it('opens @Bot with a prefilled draft and keeps the original Chat provider and text', async () => {
  const open = vi.fn(), submit = vi.fn();
  client.bots = { directChat:vi.fn(async()=> 'chat_bot'), ensureDirectChat:vi.fn(async()=> 'chat_bot'), directBot:vi.fn(async(id:string)=>id === 'chat_bot' ? agent.id:null), interactions:vi.fn(async()=>[]), tasks:vi.fn(async()=>[]), authority:vi.fn(async()=>({grants:[],connections:[],memory:{items:[]},routines:[],pendingInteractions:[]})) } as never;
  vi.mocked(client.list).mockResolvedValue({enabled:true,agents:[botDefinition]});
  const props={...base,onSwitchConversation:open,onSubmit:submit,agentClient:client};
  const {rerender}=render(<ChatApp {...props}/>);
  const editor=screen.getByRole('textbox',{name:'Message chat'});
  fireEvent.change(editor,{target:{value:'Please draft a note @mee'}});
  fireEvent.click(await screen.findByRole('option',{name:/Meeting helper/}));
  await waitFor(()=>expect(open).toHaveBeenCalledWith('chat_bot'));
  expect(client.bots!.ensureDirectChat).toHaveBeenCalledWith(agent.id);
  expect(submit).not.toHaveBeenCalled();
  expect((editor as HTMLTextAreaElement).value).toBe('Please draft a note @mee');
  rerender(<ChatApp {...props} sessionId='chat_bot'/>);
  expect((screen.getByRole('textbox',{name:'Message chat'}) as HTMLTextAreaElement).value).toBe('Please draft a note');
  expect(screen.queryByRole('button',{name:'Remove Meeting helper'})).toBeNull();
});
it.each([undefined,'chat_original'])('returns a conflicting Bot handoff to retained Web source %s with references',async(sourceId)=>{
 const submit=vi.fn();
 client.bots={directChat:vi.fn(async()=> 'chat_bot'), ensureDirectChat:vi.fn(async()=> 'chat_bot'),directBot:vi.fn(async(id:string)=>id==='chat_bot'?agent.id:null),interactions:vi.fn(async()=>[]),tasks:vi.fn(async()=>[]),authority:vi.fn(async()=>({grants:[],connections:[],memory:{items:[]},routines:[],pendingInteractions:[]}))} as never;
 vi.mocked(client.list).mockResolvedValue({enabled:true,agents:[botDefinition]});
 function Workspace(){const[id,setId]=React.useState<string|undefined>('chat_bot');return <><button onClick={()=>setId(sourceId)}>Begin original source</button><ChatApp {...base} messages={id?base.messages:[]} sessionId={id} onNewChat={()=>setId(undefined)} onSwitchConversation={setId} onSubmit={submit} agentClient={client}/></>;}
 render(<Workspace/>);const editor=()=>screen.getByRole('textbox',{name:'Message chat'}) as HTMLTextAreaElement;
 await waitFor(()=>expect(editor().disabled).toBe(false));fireEvent.change(editor(),{target:{value:'Protected target draft'}});
 fireEvent.click(screen.getByRole('button',{name:'Begin original source'}));
 fireEvent.change(editor(),{target:{value:'@no'}});fireEvent.click(await screen.findByRole('option',{name:/Meeting notes/}));
 fireEvent.change(editor(),{target:{value:'Recover this original draft @mee'}});fireEvent.click(await screen.findByRole('option',{name:/Meeting helper/}));
 await screen.findByRole('button',{name:'Return to original draft'});expect(editor().value).toBe('Protected target draft');expect(screen.queryByRole('button',{name:'Remove Meeting notes'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Return to original draft'}));
 await waitFor(()=>expect(editor().value).toBe('Recover this original draft @mee'));expect(screen.getByRole('button',{name:'Remove Meeting notes'})).toBeTruthy();expect(submit).not.toHaveBeenCalled();
 fireEvent.click(screen.getAllByRole('button',{name:'New chat'})[0]!);await waitFor(()=>expect(editor().value).toBe(''));expect(screen.queryByRole('button',{name:'Return to original draft'})).toBeNull();
});
it('keeps Web local files and draft in place instead of navigating to a Bot',async()=>{
 const open=vi.fn(),submit=vi.fn();client.bots={directChat:vi.fn(async()=> 'chat_bot'), ensureDirectChat:vi.fn(async()=> 'chat_bot'),directBot:vi.fn(async()=>null)} as never;
 vi.mocked(client.list).mockResolvedValue({enabled:true,agents:[botDefinition]});
 const catalog=createCanonicalProviderCatalogFixture();catalog.instances[0]!.supports.attachments=['file'];vi.stubGlobal('fetch',vi.fn(async()=>Response.json(catalog)));
 render(<ChatApp {...base} onSubmit={submit} agentClient={client} onSwitchConversation={open}/>);
 await waitFor(()=>expect((screen.getByRole('button',{name:'Attach files'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.change(screen.getByLabelText('Attach files',{selector:'input'}),{target:{files:[new File(['Source'],'original.txt',{type:'text/plain'})]}});
 const editor=screen.getByRole('textbox',{name:'Message chat'});fireEvent.change(editor,{target:{value:'Keep this file and text @mee'}});fireEvent.click(await screen.findByRole('option',{name:/Meeting helper/}));
 await screen.findByText(/Remove or send the attached files/);expect((editor as HTMLTextAreaElement).value).toBe('Keep this file and text @mee');expect(screen.getByRole('button',{name:'Remove original.txt'})).toBeTruthy();expect(open).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});
