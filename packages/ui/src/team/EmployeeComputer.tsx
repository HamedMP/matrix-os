import { useEffect, useState } from "react";
import { MatrixClientError, type ComputerClient } from "@matrix-os/client";
import type { RabbitProfile } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import type { TeamEmployeeRecordComputer } from "./TeamEmployeePanel.js";
import { EmployeeDesktop } from "./EmployeeDesktop.js";

type Quote = Awaited<ReturnType<ComputerClient["rabbits"]["employees"]["computer"]["quote"]>>;
const amount = (minor: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(minor / 100);

export function EmployeeComputer({ source, profile, onChanged }: {
  source: TeamEmployeeRecordComputer; profile: RabbitProfile; onChanged(): void;
}) {
  const api = source.client.computer(source.slot).rabbits.employees.computer;
  const subject = { organizationId: source.organizationId, rabbitId: profile.rabbitId };
  const binding = useSectionResource(signal => api.resolve(subject, { signal }), JSON.stringify([subject, profile.home.computerId]));
  useEffect(() => {
    if (binding.data?.status !== "provisioning") return;
    const timer = setInterval(binding.reload, 10_000);
    return () => clearInterval(timer);
  }, [binding.data?.status, binding.reload]);
  const [watching, setWatching] = useState(false);
  const [review, setReview] = useState(false);
  const [payer, setPayer] = useState<"owner" | "organization">("owner");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!review) return;
    const controller = new AbortController();
    setQuote(null); setError("");
    void api.quote({ organizationId: source.organizationId, rabbitId: profile.rabbitId, payer }, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setQuote(result); },
        (err: unknown) => {
          if (!controller.signal.aborted) {
            console.warn("[team] employee quote unavailable", err instanceof Error ? err.name : "UnknownError");
            setError(err instanceof MatrixClientError && ["offline", "timeout"].includes(err.code) ? "Couldn’t reach the computer to get a quote." : "Funding is unavailable for this payer.");
          }
        });
    return () => controller.abort();
  }, [api, source.organizationId, profile.rabbitId, payer, review, attempt]);

  useEffect(() => {
    if (!review || !quote || busy) return;
    const timer = setTimeout(() => { setQuote(null); setAttempt(n => n + 1); }, Math.max(0, Date.parse(quote.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [review, quote, busy]);
  const approve = async () => {
    if (!quote || busy || quote.payer !== payer || Date.parse(quote.expiresAt) <= Date.now()) return;
    setBusy(true); setError("");
    try {
      await api.approve({ ...subject, quoteId: quote.quoteId, approved: true });
      setReview(false); setQuote(null); binding.reload(); onChanged();
    } catch (err: unknown) {
      console.warn("[team] employee approval unavailable", err instanceof Error ? err.name : "UnknownError");
      setError("Couldn’t confirm the allocation. Check the computer or request a new quote."); binding.reload();
    } finally { setBusy(false); }
  };
  if (binding.status === "error") return <SectionError title="Computer unavailable" onRetry={binding.reload} />;
  if (!binding.data) return <SectionLoading slow={binding.slow} label="Finding work computer" />;
  const machine = binding.data;
  if (watching && machine.computerId) return <EmployeeDesktop source={source} employee={profile.name} rabbitId={profile.rabbitId}
    computerId={machine.computerId} onLeave={() => setWatching(false)} />;
  return <section className="employee-computer-card">
    <strong>Work computer</strong>
    {machine.computerId ? <><p>{profile.name}’s work computer · {machine.development ? "Development VM" : "Assigned computer"}{machine.size && machine.region && <> · {machine.size} · {machine.region}</>}</p>
      {machine.status === "provisioning" ? <span role="status">Setting up the work computer…</span> : machine.status === "unavailable"
        ? <SectionError title="Computer unavailable" onRetry={binding.reload} />
        : <Button tone="studio" size="sm" onClick={() => setWatching(true)}>Teleport</Button>}</> :
      <><p>No computer assigned</p>{machine.canFund && <Button tone="studio" size="sm" onClick={() => setReview(true)}>Give this employee a computer</Button>}</>}
    {review && <StudioDialog open title={`Give ${profile.name} a computer`} onClose={() => { if (!busy) { setReview(false); setQuote(null); } }}
      footer={<><Button tone="studio" variant="ghost" disabled={busy} onClick={() => { setReview(false); setQuote(null); }}>Cancel</Button>
        <Button tone="studio" disabled={!quote || quote.payer !== payer || busy || !!error} onClick={approve}>Approve and create</Button></>}>
      <label>Payer <Select value={payer} disabled={busy} onValueChange={value => { setQuote(null); setPayer(value === "organization" ? "organization" : "owner"); }}>
        <SelectTrigger aria-label="Payer" tone="studio"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="owner">My account</SelectItem><SelectItem value="organization">Organization</SelectItem></SelectContent>
      </Select></label>
      {quote && <dl className="employee-cost-preview"><dt>Computer</dt><dd>{quote.size} · {quote.region}</dd>
        <dt>Monthly estimate{quote.provider === "development" && " if paid"}</dt><dd>{amount(quote.estimateMinor)}</dd><dt>Monthly limit{quote.provider === "development" && " if paid"}</dt><dd>{amount(quote.capMinor)}</dd>
        <dt>Quote expires</dt><dd>{new Date(quote.expiresAt).toLocaleTimeString()}</dd></dl>}
      {quote?.provider === "development" && <p>Development VM. No charge.</p>}
      {error ? <SectionError title={error} onRetry={() => setAttempt(n => n + 1)} /> : !quote && <SectionLoading slow label="Loading cost preview" />}
    </StudioDialog>}
  </section>;
}
