import React from "react";
import { createRoot } from "react-dom/client";
import { WebNewChatRow, WEB_CHAT_RAIL_INSET } from "../../../shell/src/components/chat/WebChatRailRows";
import { WebChatRailControls } from "../../../shell/src/components/chat/WebChatRailControls";
import { SharedWithMeRow } from "../../../shell/src/components/chat/SharedWithMeNav";

// The Agents headings' own markup, with the product CSS the test adds; their container is ChatApp's.
const heading = (label: string) => <section className="matrix-chat-agents-rail"><div data-slot="chat-sidebar-section-heading" className="matrix-chat-agents-group-heading">
  <button type="button" aria-label={label} className="matrix-chat-agents-heading"><svg width="15" height="15" /><span>{label}</span></button></div></section>;
createRoot(document.getElementById("root")!).render(<div style={{ width: 240 }}>
  <div className={WEB_CHAT_RAIL_INSET}><WebNewChatRow onNewChat={() => {}} /></div>
  <WebChatRailControls onSearch={() => {}} />
  <SharedWithMeRow active={false} pending={0} onOpen={() => {}} />
  <div className={WEB_CHAT_RAIL_INSET}>{heading("Schedules")}{heading("Agents")}</div>
</div>);
