import React from "react";
import { createRoot } from "react-dom/client";
import { ChatAgentsRailSection } from "../../../packages/ui/src/chat-agents/ChatAgentsRailSection";
import { ChatAgentsWorkspace } from "../../../packages/ui/src/chat-agents/ChatAgentsNavigation";
import type { ChatAgentClient } from "../../../packages/ui/src/chat-agents/client";
import { WebChatRailHeader, WEB_CHAT_RAIL_INSET } from "../../../shell/src/components/chat/WebChatRailRows";
import { WebChatRailControls } from "../../../shell/src/components/chat/WebChatRailControls";
import { SharedWithMeRow } from "../../../shell/src/components/chat/SharedWithMeNav";

// Only what the closed rail section reads; Schedules shows when bots.routines exists.
const client = { list: async () => ({ enabled: true, agents: [] }), bots: { routines: { list: async () => ({ items: [], pending: [], nextCursor: null }) } } } as unknown as ChatAgentClient;

function Rail({ mobile }: { mobile: boolean }) {
  return <div data-rail={mobile ? "mobile" : "desktop"} style={{ width: mobile ? 320 : 240 }}>
    <WebChatRailHeader mobile={mobile} touchIcon="size-9" onClose={() => {}} onNewChat={() => {}} />
    {mobile ? null : <>
      <WebChatRailControls onSearch={() => {}} />
      <SharedWithMeRow active={false} pending={0} onOpen={() => {}} />
      <div className={WEB_CHAT_RAIL_INSET}><ChatAgentsWorkspace><ChatAgentsRailSection client={client} expanded={false} onExpandedChange={() => {}} /></ChatAgentsWorkspace></div>
    </>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<><Rail mobile={false} /><Rail mobile /></>);
