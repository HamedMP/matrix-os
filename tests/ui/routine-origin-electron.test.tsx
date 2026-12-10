// @vitest-environment jsdom
import React from "react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import type {BotInteraction,RoutineChatOriginView} from "@matrix-os/contracts";
import type {CanonicalChatInvalidation,ChatAgentClient} from "@matrix-os/ui";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { createCanonicalChatClient } from "@desktop/renderer/src/lib/canonical-chat-client";
import {nativeScheduledMessageFixture} from "../helpers/native-scheduled-message-fixture";
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
afterEach(()=>{cleanup();vi.clearAllMocks();vi.unstubAllGlobals();});
const desktopHandoff = vi.hoisted(()=>({destination:vi.fn(),invoke:vi.fn()}));
vi.mock("../../desktop/src/renderer/src/features/chat/routine-action-confirmation",()=>({desktopRoutineConfirmationDestination:desktopHandoff.destination}));
vi.mock("../../desktop/src/renderer/src/lib/operator",()=>({invoke:desktopHandoff.invoke}));
const interaction:BotInteraction={interactionId:"in_abcdefgh",chatId:"chat_executor",agentId:"bot_existing",taskId:"task_execution",kind:"approval",blocking:true,status:"pending",expiresAt:"2099-01-01T00:00:00.000Z",revision:7,payload:{kind:"approval",tool:"routine.activate",audience:"direct",policyRevision:3,argsDigest:"a".repeat(64),preview:JSON.stringify({proposal:{name:"Morning brief",prompt:"Write a private brief.",schedule:{kind:"once",at:"2099-01-01T00:00:00.000Z"},selection:{instanceId:"matrix_chatgpt_plan",model:"gpt-6-luna"},authorizedEffects:["read"]},source:{accountId:"account_private",computerId:"computer_fixture",grantRevision:3,definitionRevision:2}})}};
const transcript = {
  turns: [{ id: "turn_source", startedAt: 1, endedAt: 2, active: false, work: [],
    user: { kind: "message" as const, role: "user" as const, phase: "final" as const, id: "msg_source",
      markdown: "Schedule a morning brief", copyText: "Schedule a morning brief", timestamp: 1 } }],
  callbacks: { copyText: vi.fn(async () => undefined) },
};
function fixture(pending=false){const chat=nativeScheduledMessageFixture().record.chat;
 const view:RoutineChatOriginView={sourceChatId:chat.id,pending:pending?[{sourceChatId:chat.id,anchorMessageId:"msg_source",interaction}]:[],deliveries:[],hasMore:false,deliveryPending:false};
 const get=vi.fn(async()=>view),resolve=vi.fn();const client={bots:{routineOrigin:{get,resolve}}} as unknown as ChatAgentClient;return {chat,client,get,resolve};}
it("keeps ordinary Electron scheduling conversational without a persistent creation button",async()=>{
 const {SourceChatRoutines}=await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");const {chat,client,get}=fixture();
 render(<SourceChatRoutines client={client} chat={chat} ordinary revision={0} {...transcript}/>);await waitFor(()=>expect(get).toHaveBeenCalled());
 expect(screen.queryByRole("button",{name:"Persistent task"})).toBeNull();expect(desktopHandoff.destination).not.toHaveBeenCalled();
});
it("keeps the Electron source-read cooldown when the same Chat temporarily loses eligibility", async () => {
 const { SourceChatRoutines } = await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");
 const { chat, client, get } = fixture();
 get.mockRejectedValueOnce(Object.assign(new Error("limited"), { httpStatus: 429 }));
 const identity = { computer: "fixture", owner: "owner" };
 vi.useFakeTimers();
 try {
  const card = render(<SourceChatRoutines client={client} chat={chat} ordinary revision={0} identity={identity} {...transcript} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(get).toHaveBeenCalledTimes(1);
  card.rerender(<SourceChatRoutines client={client} chat={chat} ordinary={false} revision={1} identity={identity} {...transcript} />);
  card.rerender(<SourceChatRoutines client={client} chat={chat} ordinary revision={2} identity={identity} {...transcript} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(get).toHaveBeenCalledTimes(2);
 } finally { cleanup(); vi.useRealTimers(); }
});
it("shows the first approval after Electron loses the response body without a second event", async () => {
 const { SourceChatRoutines } = await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");
 const { chat, get } = fixture(true);
 const pending = await get();
 const interrupted = new Response(new ReadableStream<Uint8Array>({
  start: controller => controller.enqueue(new TextEncoder().encode('{"pending":[')),
  pull: controller => controller.error(new TypeError("connection lost during body read")),
 }), { headers: { "content-type": "application/json" } });
 const fetchFn = vi.fn().mockResolvedValueOnce(Response.json({ ...pending, pending: [] }))
  .mockResolvedValueOnce(interrupted).mockResolvedValueOnce(Response.json(pending));
 const api = createApiClient({ baseUrl: "https://fixture.test", getRuntimeSlot: () => "primary", fetchFn });
 const client = createCanonicalChatClient(api).agents;
 let invalidate!: (event: CanonicalChatInvalidation) => void;
 const events = { subscribe: (listener: typeof invalidate) => { invalidate = listener; return { dispose() {} }; } };
 vi.useFakeTimers();
 try {
  render(<SourceChatRoutines client={client} chat={chat} ordinary events={events} {...transcript} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(fetchFn).toHaveBeenCalledTimes(1);
  await act(async () => {
   invalidate({ type: "chat.changed", chatId: chat.id, cursor: 1, revision: 1, eventType: "interaction.requested" });
   await vi.advanceTimersByTimeAsync(4_999);
  });
  expect(fetchFn).toHaveBeenCalledTimes(2);
  expect(interrupted.bodyUsed).toBe(true);
  expect(screen.queryByRole("region", { name: "Schedule Morning brief" })).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByRole("region", { name: "Schedule Morning brief" })).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(fetchFn).toHaveBeenCalledTimes(3);
 } finally { cleanup(); vi.useRealTimers(); }
});
it("does not open the old source browser if the Electron approval unmounts during Computer lookup",async()=>{
 const {SourceChatRoutines}=await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");
 let finish!:()=>void;desktopHandoff.destination.mockImplementation(async()=>{await new Promise<void>(r=>{finish=r;});return {connection:{platformHost:"https://app.example.test"},computer:{gatewayPath:"/vm/fixture"},current:()=>true};});
 const {chat,client}=fixture(true);const card=render(<SourceChatRoutines client={client} chat={chat} ordinary revision={0} {...transcript}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Review in browser"}));card.unmount();await act(async()=>{finish();});expect(desktopHandoff.invoke).not.toHaveBeenCalled();
});
it("opens the existing schedule approval in the source browser with selectors only",async()=>{
 const {SourceChatRoutines}=await import("../../desktop/src/renderer/src/features/chat/SourceChatRoutines");
 desktopHandoff.destination.mockResolvedValue({connection:{platformHost:"https://app.example.test"},computer:{gatewayPath:"/vm/fixture?runtime=dev"},current:()=>true});
 const {chat,client,resolve}=fixture(true);render(<SourceChatRoutines client={client} chat={chat} ordinary revision={0} {...transcript}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Review in browser"}));
 await screen.findByRole("status");expect(desktopHandoff.invoke).toHaveBeenCalledWith("shell:open-external",{url:`https://app.example.test/vm/fixture/routine-cli/confirm?runtime=dev&originChat=${chat.id}&interaction=in_abcdefgh`});
 expect(resolve).not.toHaveBeenCalled();expect(screen.queryByRole("button",{name:"Persistent task"})).toBeNull();
});
