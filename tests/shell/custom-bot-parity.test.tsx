// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSubmitOptions } from "../../shell/src/hooks/useChatState.js";
import { ChatApp } from "../../shell/src/components/ChatApp.js";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat.js";
import { saved, clientFixture } from "../desktop/chat-agents-fixture.js";
const state = vi.hoisted(()=>({ catalog: null as unknown }));
vi.mock("../../shell/src/components/chat-app-provider-setup.js", ()=>({
 useChatProviderState: ()=>({ catalog:state.catalog, loading:false, selected:null, refresh:vi.fn() }), WebProviderDriverIcon:()=>null,
}));
vi.mock("@clerk/nextjs", async original=>({...(await original<typeof import("@clerk/nextjs")>()),useOrganization:()=>({organization:null}),useAuth:()=>({userId:null,sessionId:null})}));
afterEach(cleanup);
it("keeps Web Bot definition discovery loading rather than reporting an identity failure", async () => {
 const client = { ...clientFixture(), list: vi.fn(() => new Promise<{ enabled: boolean; agents: never[] }>(() => undefined)),
  bots: { directBot: vi.fn(async () => saved.id) } };
 render(<ChatApp messages={[]} sessionId="chat_custom" busy={false} connected conversations={[]} onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()} agentClient={client as never}/>);
 await waitFor(() => expect(client.list.mock.calls.length).toBeGreaterThanOrEqual(2));
 expect(screen.getByText("Loading Chat identity…").closest('[role="status"]')).toBeTruthy();
 expect(screen.queryByText("Chat identity could not be loaded. Try again.")).toBeNull();
});
function customBotClient() {
 const catalog=createCanonicalProviderCatalogFixture(),base=catalog.instances[0]!;
 catalog.instances=[{...base,id:saved.selection.instanceId,driverKind:"hermes",displayName:"Hermes",models:[{...base.models[0]!,id:saved.selection.model}],supports:{...base.supports,permissionModes:["full_access"]}}];state.catalog=catalog;
 const baseClient=clientFixture();baseClient.list.mockResolvedValue({enabled:true,agents:[saved]});
 const bots={directBot:vi.fn(async()=>saved.id),directChat:vi.fn(async()=>"chat_custom"),interactions:vi.fn(),tasks:vi.fn(),authority:vi.fn()};
 return { ...baseClient, bots };
}
it.each(["Web Canvas","Web Desktop","Web Mobile"])("%s keeps a custom Bot executor and resets explicit Full access after sending",async surface=>{
 const client=customBotClient(), bots=client.bots;
 const submit=vi.fn(async()=>true);
 render(<ChatApp mobile={surface==="Web Mobile"} messages={[]} sessionId="chat_custom" busy={false} connected conversations={[]} onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={submit} agentClient={client as never}/>);
 await screen.findByRole("button",{name:"Allow once"}); const input=screen.getByRole("textbox",{name:/message/i});
 fireEvent.change(input,{target:{value:"Read only"}});
 expect(screen.getByRole("button",{name:/send/i})).toHaveProperty("disabled",true);
 fireEvent.click(screen.getByRole("button", { name: "Not now" }));
 expect(screen.getByText(/Full access is off/)).toBeTruthy();
 expect(input).toHaveProperty("value", "Read only");
 expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
 fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
 expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
 fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
 expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
 expect(submit).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
 fireEvent.click(screen.getByRole("button",{name:/send/i}));
 await waitFor(()=>expect(submit).toHaveBeenCalledWith("Read only",undefined,expect.objectContaining({instanceId:saved.selection.instanceId,model:saved.selection.model,permissionMode:"full_access",resources:[{kind:"agent",id:saved.id,label:saved.name,revision:"1"}]})));
 await screen.findByRole("button", { name: "Not now" });
 expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
 expect(bots.authority).not.toHaveBeenCalled();expect(bots.interactions).not.toHaveBeenCalled();expect(bots.tasks).not.toHaveBeenCalled();
 expect(document.querySelector('[data-slot="chat-session-header"]')).toBeNull();
});

it.each(["returns false", "throws"])("requires renewed consent for each elevated Bot retry when replay %s", async outcome => {
  const submit = vi.fn(async (_text: string, _files: unknown, options?: ChatSubmitOptions) => {
    options?.onShown?.();
    options?.onAdmissionUnconfirmed?.();
    return false;
  });
  const props = {
    messages: [], sessionId: "chat_custom", busy: false, connected: true, conversations: [],
    onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit: submit, agentClient: customBotClient() as never,
  };
  const view = render(<ChatApp {...props} />);
  const allow = await screen.findByRole("button", { name: "Allow once" });
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "Check my files" } });
  fireEvent.click(allow);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const retry = await screen.findByRole("button", { name: "Retry message" });
  expect(retry).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  expect(retry).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  expect(retry).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  if (outcome === "throws") submit.mockRejectedValueOnce(new Error("Unconfirmed"));
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByRole("button", { name: "Dismiss retry" })).toHaveProperty("disabled", false));
  expect(retry).toHaveProperty("disabled", true);
  fireEvent.click(retry);
  expect(submit).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  expect(retry).toHaveProperty("disabled", false);
  view.rerender(<ChatApp {...props} sessionId="chat_other" />);
  expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();
  view.rerender(<ChatApp {...props} />);
  const restoredRetry = await screen.findByRole("button", { name: "Retry message" });
  expect(restoredRetry).toHaveProperty("disabled", true);
  fireEvent.click(restoredRetry);
  expect(submit).toHaveBeenCalledTimes(2);

  fireEvent.click(await screen.findByRole("button", { name: "Allow once" }));
  submit.mockResolvedValueOnce(true);
  fireEvent.click(restoredRetry);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull());
  expect(submit).toHaveBeenCalledTimes(3);
  const requestId = submit.mock.calls[0]![2]?.clientRequestId;
  expect(requestId).toBeTruthy();
  for (const [, , options] of submit.mock.calls) {
    expect(options).toMatchObject({ clientRequestId: requestId, permissionMode: "full_access" });
  }
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "New request" } });
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
});
