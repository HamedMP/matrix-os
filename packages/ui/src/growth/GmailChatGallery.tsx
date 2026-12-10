"use client";

import { useState, type ReactNode } from "react";
import type { InboxSummary } from "@matrix-os/contracts/growth";
import { GmailConnectCard } from "./GmailConnectCard.js";
import { InboxSummaryCard } from "./InboxSummaryCard.js";

const rabbit = new URL("./gmail-chat-rabbit.webp", import.meta.url).href;
const summary: InboxSummary = {
  generatedAt: "2026-12-07T10:00:00Z",
  groups: {
    needsReply: [
      { threadRef: "design", from: "Maya Chen", subject: "Can you confirm Thursday’s design review?" },
      { threadRef: "invoice", from: "Northwind billing", subject: "Invoice #2209 is 5 days overdue" },
      { threadRef: "flights", from: "Leo Park", subject: "Question about the Lisbon flights" },
    ],
    waitingOnOthers: [
      { threadRef: "contract", from: "Sam Ortiz", subject: "Sent the contract. You are waiting on a signature." },
      { threadRef: "plot", from: "Garden Club", subject: "Your plot request is pending" },
    ],
    fyi: [
      { threadRef: "github", from: "GitHub", subject: "2 pull requests merged in billing-api" },
      { threadRef: "bank", from: "Bank", subject: "Card statement ready" },
    ],
  },
  newsletterCount: 14,
};

function InboxConversation({ lead, children }: { lead: string; children: ReactNode }) {
  return (
    <div className="growth-gmail-example">
      <div className="growth-gmail-request">Summarise my inbox</div>
      <div className="growth-gmail-answer">
        <img src={rabbit} alt="" />
        <div><p>{lead}</p>{children}</div>
      </div>
    </div>
  );
}

/** Figma 81.14 and 81.15, with a synthetic inbox. Real consent is handled by Google. */
export function GmailChatGallery() {
  const [consent, setConsent] = useState<"prompt" | "requested" | "dismissed">("prompt");
  const [nextStep, setNextStep] = useState("");
  return (
    <>
      <section className="st-gallery-board" aria-label="81.14 Gmail in Chat">
        <InboxConversation lead="I can do that once Gmail is connected.">
          {consent === "prompt" ? <GmailConnectCard access={{ state: "connect", verifiedLine: false }}
            purpose="read your inbox" onConnect={() => setConsent("requested")} onDismiss={() => setConsent("dismissed")}
          /> : <p role="status">{consent === "requested" ? "The live flow asks Google for read-only access." : "Gmail was skipped."}</p>}
        </InboxConversation>
      </section>
      <section className="st-gallery-board" aria-label="81.15 Gmail inbox summary">
        <InboxConversation lead="Here’s your inbox since yesterday:">
          <InboxSummaryCard summary={summary}
            onDraftReplies={() => setNextStep("Drafting replies needs a separate Gmail grant.")}
            onMorningRoutine={() => setNextStep("Your morning routine would be set up here.")}
          />
          {nextStep && <p role="status">{nextStep}</p>}
        </InboxConversation>
      </section>
    </>
  );
}
