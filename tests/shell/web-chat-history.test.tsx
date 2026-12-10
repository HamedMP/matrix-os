// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWebChatHistory } from "../../shell/src/components/chat/useWebChatHistory";
afterEach(cleanup);
beforeEach(() => {
 HTMLDialogElement.prototype.showModal = function () { this.open = true; };
 HTMLDialogElement.prototype.close = function () { this.open = false; };
});
it.each(["rejected", "partial"])("keeps a newer archive notice when an older Undo is %s", async outcome=>{
 let finish!: (ids: readonly string[])=>void, fail!: (cause: Error)=>void;
 const restoreMany=vi.fn(()=>new Promise<readonly string[]>((resolve,reject)=>{finish=resolve;fail=reject;}));
 const archiveProjectChats=vi.fn(async()=>({archived:[{chatId:"chat_a",revision:2},{chatId:"chat_b",revision:2}],archivedCount:2,skippedCount:0}));
 const archive=vi.fn(async()=>({chatId:"chat_new",revision:2}));
 function Harness(){const history=useWebChatHistory({archive,archiveProjectChats,restoreMany});return <>
  <button onClick={()=>void history.archiveProject("project","project","First project")}>Archive project</button>
  <button onClick={()=>void history.archiveChat({id:"chat_new",title:"Newer chat",preview:"",messageCount:1,updatedAt:1})}>Archive newer</button>{history.toast}
 </>;}
 render(<Harness/>);
 fireEvent.click(screen.getByRole("button",{name:"Archive project"}));
 fireEvent.click(await screen.findByRole("button",{name:"Undo"}));
 await waitFor(()=>expect(restoreMany).toHaveBeenCalledOnce());
 fireEvent.click(screen.getByRole("button",{name:"Archive newer"}));
 await screen.findByText("Archived Newer chat");
 await act(async()=>{if(outcome==="rejected")fail(new Error("RestoreUnavailable"));else finish(["chat_a"]);});
 expect(screen.getByText("Archived Newer chat")).toBeTruthy();
 expect(screen.queryByText("Chats could not be restored. Try again.")).toBeNull();
});

it.each(["Control", "Meta"])("confirms desktop archive Undo with %s-Z and preserves text Undo", async modifier => {
 const restore = vi.fn(async () => true);
 const archive = vi.fn(async () => ({ chatId: "chat_keyboard", revision: 2 }));
 function Harness() {
  const history = useWebChatHistory({ archive, restore });
  return <div data-chat-notification-host style={{position:"relative"}}>
   <button onClick={() => void history.archiveChat({id:"chat_keyboard",title:"Keyboard chat",preview:"",messageCount:1,updatedAt:1})}>Archive</button>
   <textarea aria-label="Draft"/>{history.toast}
  </div>;
 }
 render(<Harness/>);
 fireEvent.click(screen.getByRole("button", {name:"Archive",exact:true}));
 await screen.findByRole("button", {name:"View archived"});
 const shortcut = {key:"z",ctrlKey:modifier==="Control",metaKey:modifier==="Meta"};
 expect(fireEvent.keyDown(screen.getByRole("textbox"),shortcut)).toBe(true);
 expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
 fireEvent.keyDown(window,shortcut);
 const dialog = await screen.findByRole("dialog",{name:"Undo archive?"});
 expect(dialog.textContent).toContain("Keyboard chat");
 expect(restore).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
 expect(restore).not.toHaveBeenCalled();
 fireEvent.keyDown(window,shortcut);
 fireEvent.click(await screen.findByRole("button",{name:"Undo archive",exact:true}));
 await waitFor(() => expect(restore).toHaveBeenCalledWith("chat_keyboard",2));
 await waitFor(() => expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull());
});

it("clears a stale keyboard target when the archive page restores that chat", async () => {
 const archive=vi.fn(async()=>({chatId:"chat_keyboard",revision:2}));
 const client={list:vi.fn(),search:vi.fn(),delete:vi.fn(),updateLifecycle:vi.fn(async()=>({chat:{id:"chat_keyboard",revision:3,lifecycle:"active"}}))};
 function Harness(){const history=useWebChatHistory({archive,client:client as never});return <>
  <button onClick={()=>void history.archiveChat({id:"chat_keyboard",title:"Keyboard chat",preview:"",messageCount:1,updatedAt:1})}>Archive</button>
  <button onClick={()=>void history.pageClient!.updateLifecycle("chat_keyboard",{baseRevision:2,lifecycle:"active"})}>Restore on archive page</button>{history.toast}
 </>;}
 render(<Harness/>);fireEvent.click(screen.getByRole("button",{name:"Archive",exact:true}));await screen.findByRole("button",{name:"View archived"});
 fireEvent.click(screen.getByRole("button",{name:"Restore on archive page"}));await waitFor(()=>expect(client.updateLifecycle).toHaveBeenCalledOnce());
 await act(async()=>{});fireEvent.keyDown(window,{key:"z",metaKey:true});expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
});
