import { useState } from "react";
import { LockKeyhole, ArrowUp } from "lucide-react";
import { Button } from "../../Button.js";

const refund = "What’s our refund policy for annual plans, and who owns it?";
const salary = "What’s the salary band for the Staff Designer role?";
const refundSources = [
  { title: "Refund policy", detail: "Notion · Finance · 12 Nov", text: "Annual plans get a pro-rata refund within 30 days of renewal. Priya Nair owns this policy and last reviewed it on 12 Nov." },
  { title: "Message to @Matrix", detail: "Slack · #finance · 3 Dec", text: "After 30 days, offer account credit instead." },
  { title: "FIN-212 Refund approvals", detail: "Linear · Finance", text: "Refunds over €2,000 require Finance approval." },
];
const careers = { title: "Careers / Staff Designer", detail: "Notion · People space", text: "The Staff Designer role is open on the careers page." };
const refundAnswer = [
  "Annual plans get a pro-rata refund within 30 days of renewal [1]. After 30 days, offer account credit instead [1][2].",
  "Refunds over €2,000 need a Finance approval in Linear [3]. Priya Nair owns the policy and last reviewed it on 12 Nov [1].",
];

export function CompanySampleAsk({ initialQuestion }: { initialQuestion: string }) {
  const [query, setQuery] = useState(initialQuestion || refund);
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState<typeof careers | null>(null);
  const [preview, setPreview] = useState<"support" | "access" | "people" | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const restricted = query === salary;
  const isRefund = query === refund || query === "How do I request a refund for a customer?";
  const sources = restricted ? [careers] : isRefund ? refundSources : [];
  const citedAnswer = [...refundAnswer, ...sources.map((source, i) => `[${i + 1}] ${source.title} · ${source.detail}`)].join("\n\n");
  function ask(value: string) { setQuery(value); setDraft(""); setOpened(null); setPreview(null); setCopyStatus(""); }
  async function copyAnswer() {
    try { await navigator.clipboard.writeText(citedAnswer); setCopyStatus("Answer and sources copied."); }
    catch (error: unknown) {
      console.debug("[brain] sample clipboard unavailable:", error instanceof Error ? error.name : typeof error);
      setPreview("support");
      setCopyStatus("Select the answer and sources in the draft to copy them.");
    }
  }
  return <div className="mxc-body mxc-body--ask"><div className="mxc-thread">
    <article><p className="mxc-question">{query}</p><p className="mxc-response-by"><span className="mxc-response-mark" aria-hidden="true">M</span><strong>Northwind brain</strong> {isRefund && <small>{sources.length} sources used · sample access check</small>}</p>
      {restricted ? <><div className="mxc-card mxc-restriction"><h2><LockKeyhole size={17} /> I can’t show you this</h2><p>You don’t have access to that information.</p>
        <div className="mxc-actions"><Button tone="studio" size="sm" variant="primary" onClick={() => setPreview("access")}>Request access from Priya Nair</Button>
          <Button tone="studio" size="sm" variant="secondary" onClick={() => setPreview("people")}>Ask in #people</Button></div></div><h3>What I can share</h3><p className="mxc-answer">The role is open and listed on the careers page. [1]</p></> :
        isRefund ? refundAnswer.map(line => <p key={line} className="mxc-answer">{line}</p>) :
          <p>This sample has no sources for that question. Try the refund policy or the Staff Designer role.</p>}
      {sources.length > 0 && <>{!restricted && <h3>Sources</h3>}<div className="mxc-citations">{sources.map((source, i) => <button key={source.title} onClick={() => setOpened(source)}>
        <b>{i + 1}</b><i aria-hidden="true" className={"mxc-logo is-" + source.detail.split(" ")[0]!.toLowerCase()} /><span>{source.title}<small>{source.detail}</small></span><i className="mxc-pill">You can open</i></button>)}</div></>}
      {isRefund && <><div className="mxc-notice"><span><LockKeyhole size={14} /> 1 restricted source excluded.</span>
        <Button tone="studio" size="sm" variant="ghost" onClick={() => setPreview("access")}>Ask Priya for access</Button></div>
        <div className="mxc-actions"><Button tone="studio" size="sm" variant="secondary" onClick={() => void copyAnswer()}>Copy with sources</Button>
          <Button tone="studio" size="sm" variant="secondary" onClick={() => setPreview("support")}>Share to #support</Button></div></>}
      {preview && <section className="mxc-card mxc-draft" aria-label={preview === "access" ? "Sample request to Priya Nair" : "Sample draft for #" + preview}>
        <h2>{preview === "access" ? "Sample request to Priya Nair" : "Sample draft for #" + preview}</h2>
        <p>{preview === "support" ? citedAnswer : query}</p>
        <Button tone="studio" size="sm" onClick={() => setPreview(null)}>Close draft</Button></section>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {opened && <section className="mxc-card" aria-label="Sample source"><h2>{opened.title}</h2><p>{opened.text}</p><Button tone="studio" size="sm" onClick={() => setOpened(null)}>Close source</Button></section>}
    </article>
    <form className="mxc-compose" onSubmit={event => { event.preventDefault(); if (draft.trim()) ask(draft.trim()); }}>
      <label><span className="sr-only">Ask Northwind</span><textarea placeholder="Ask a sample question" value={draft} maxLength={1024} onChange={event => setDraft(event.target.value)} /></label>
      <Button tone="studio" size="sm" disabled={!draft.trim()} aria-label="Ask question" type="submit"><ArrowUp size={14} /></Button>
    </form>
  </div><aside className="mxc-side"><h3>{restricted ? "Why" : "How this was answered"}</h3><p>Sample responses use Jordan Lee’s example permissions.</p>
    <strong>Jordan Lee</strong><small>Support · 6 groups</small><h3>Sample questions</h3>
    <button onClick={() => ask(refund)}>Refund policy for annual plans</button><button onClick={() => ask(salary)}>Salary band for the Staff Designer role</button>
    {restricted && <p>Restricted documents stay private.</p>}
  </aside></div>;
}
