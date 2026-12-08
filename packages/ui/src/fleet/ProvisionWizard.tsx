import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_HOSTED_BILLING_REGIONS, type FleetBatch, type FleetQuote, type FleetTemplate, type TeamMember } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { TeamClient } from "../team/team-client.js";
import {
  canAdvance, clampCount, etaCopy, INITIAL_WIZARD, nextStep, previousStep, quoteMatches, STARTER_TEMPLATE, templateSummary, usd, WIZARD_STEPS, type WizardState,
} from "./provision-wizard-model.js";

/** Frames 23.3 Bulk provisioning · template (3123:70486) and 23.4 Count, region, plan and cost (3123:71039). */

const card: CSSProperties = { width: "min(560px, calc(100vw - 32px))", padding: 20, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-lg, 12px)", background: "var(--matrix-card, var(--matrix-bg))", color: "var(--matrix-fg)", fontFamily: "var(--matrix-font-sans)" };
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12, margin: 0 };
const panel: CSSProperties = { border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", padding: 10 };
const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 12, fontSize: 13 };

export interface ProvisionWizardProps {
  client: TeamClient;
  organizationId: string;
  organizationName: string;
  /** Owner of the templates: the FDE's home org, or the customer org for its own admins. */
  templateOwnerOrganizationId: string;
  /** "As FDE · finna.ai" badge, when provisioning as an FDE. */
  fdeBadge?: string;
  /** Members to assign computers to (the org directory), in order. */
  members?: readonly TeamMember[];
}

function Steps({ step }: { step: WizardState["step"] }) {
  const current = WIZARD_STEPS.findIndex((entry) => entry.id === step);
  return (
    <ol style={{ display: "flex", gap: 14, listStyle: "none", padding: 0, margin: "12px 0", fontSize: 12 }}>
      {WIZARD_STEPS.map((entry, index) => (
        <li key={entry.id} aria-current={index === current ? "step" : undefined} style={{ opacity: index <= current ? 1 : 0.55, fontWeight: index === current ? 600 : 400 }}>
          {index + 1} {entry.label}
        </li>
      ))}
    </ol>
  );
}

function TemplateStep({ templates, state, setState, onCreateStarter }: { templates: FleetTemplate[] | null; state: WizardState; setState(next: WizardState): void; onCreateStarter(): void }) {
  if (templates === null) return <p role="status" style={muted}>Loading templates…</p>;
  if (templates.length === 0) {
    return (
      <div style={{ ...panel, marginTop: 12 }}>
        <p style={{ ...muted, fontSize: 13 }}>No templates yet. A template sets the apps, agents and policies each computer starts with.</p>
        <div style={{ marginTop: 10 }}><Button size="sm" onClick={onCreateStarter}>Create a starter template</Button></div>
      </div>
    );
  }
  const selected = templates.find((template) => template.templateId === state.templateId) ?? null;
  return (
    <div>
      <div style={row}>
        <span>Template</span>
        <Select value={state.templateId ?? ""} onValueChange={(templateId) => setState({ ...state, templateId })}>
          <SelectTrigger aria-label="Template"><SelectValue placeholder="Choose a template" /></SelectTrigger>
          <SelectContent>{templates.map((template) => <SelectItem key={template.templateId} value={template.templateId}>{template.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {selected ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 12 }}>
          {templateSummary(selected).map((group) => (
            <div key={group.label} style={panel}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{group.label}</div>
              <div style={{ ...muted, marginTop: 4 }}>{group.items.length > 0 ? group.items.join(" · ") : "None"}</div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CostPreview({ quote, state, quoteError, onRetry }: { quote: FleetQuote | null; state: WizardState; quoteError: boolean; onRetry(): void }) {
  if (quoteError) return <div role="alert" style={{ ...panel, marginTop: 12, fontSize: 13 }}>Couldn't price this · <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button></div>;
  if (!quote || !quoteMatches(state, quote, Date.now())) return <p role="status" style={{ ...muted, marginTop: 12 }}>Pricing…</p>;
  const line = (label: string, value: string, strong = false) => (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: strong ? 600 : 400, marginTop: 4 }}><span>{label}</span><span>{value}</span></div>
  );
  return (
    <div style={{ ...panel, marginTop: 12 }} data-testid="cost-preview">
      <div style={{ fontSize: 13, fontWeight: 500 }}>Cost preview</div>
      {line(`${quote.count} computers × ${quote.planLabel}`, `${usd(quote.lines.computeMonthlyUsd)} / month`)}
      {line("AI usage estimate (template budget)", `${usd(quote.lines.aiEstimateMonthlyUsd)} / month`)}
      {line("Setup", usd(quote.lines.setupUsd))}
      {line("Total", `${usd(quote.lines.totalMonthlyUsd)} / month`, true)}
      <p style={{ ...muted, marginTop: 6 }}>{quote.payerLabel}</p>
    </div>
  );
}

function ComputersStep({ state, setState, organizationName, memberCount }: { state: WizardState; setState(next: WizardState): void; organizationName: string; memberCount: number }) {
  return (
    <div>
      <label style={{ ...row, flexDirection: "column", alignItems: "stretch" }}>
        <span style={{ display: "flex", justifyContent: "space-between" }}><span>How many computers</span><strong>{state.count}</strong></span>
        <input type="range" min={3} max={100} value={state.count} aria-label="How many computers" onChange={(event) => setState({ ...state, count: clampCount(Number(event.target.value)) })} />
      </label>
      <div style={row}>
        <span>Assign to people</span>
        <Select value={state.assign} onValueChange={(assign) => setState({ ...state, assign: assign as WizardState["assign"] })}>
          <SelectTrigger aria-label="Assign to people"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="directory">{`From ${organizationName} directory · ${memberCount} members`}</SelectItem>
            <SelectItem value="shared">Shared computers (unassigned)</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function RegionPlanStep({ state, setState }: { state: WizardState; setState(next: WizardState): void }) {
  return (
    <>
      <div style={row}>
        <span>Region</span>
        <Select value={state.region} onValueChange={(region) => setState({ ...state, region: region as WizardState["region"] })}>
          <SelectTrigger aria-label="Region"><SelectValue /></SelectTrigger>
          <SelectContent>{MATRIX_HOSTED_BILLING_REGIONS.map((region) => <SelectItem key={region.slug} value={region.slug}>{region.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div style={row}>
        <span>Plan</span>
        <Select value={state.plan} onValueChange={(plan) => setState({ ...state, plan: plan as WizardState["plan"] })}>
          <SelectTrigger aria-label="Plan"><SelectValue /></SelectTrigger>
          <SelectContent>{MATRIX_HOSTED_BILLING_PLANS.map((plan) => <SelectItem key={plan.slug} value={plan.slug}>{`${plan.label} · ${usd(plan.monthlyUsd)}/month`}</SelectItem>)}</SelectContent>
        </Select>
      </div>
    </>
  );
}

function BatchResult({ batch, organizationName }: { batch: FleetBatch; organizationName: string }) {
  return (
    <div role="status" data-testid="batch-result">
      <h2 style={{ fontSize: 16, margin: "8px 0" }}>{batch.provisioningAvailable ? `Creating ${batch.total} computers for ${organizationName}` : "Batch saved"}</h2>
      <p style={{ ...muted, fontSize: 13 }}>
        {batch.provisioningAvailable
          ? `${batch.created} of ${batch.total} created${batch.failed > 0 ? ` · ${batch.failed} failed` : ""}.`
          : `Provisioning isn't available on this server yet, so no computers were created. The batch of ${batch.total} waits and starts once it is.`}
      </p>
    </div>
  );
}

const NO_MEMBERS: readonly TeamMember[] = [];

export function ProvisionWizard({ client, organizationId, organizationName, templateOwnerOrganizationId, fdeBadge, members = NO_MEMBERS }: ProvisionWizardProps) {
  const [state, setState] = useState<WizardState>(INITIAL_WIZARD);
  const [templates, setTemplates] = useState<FleetTemplate[] | null>(null);
  const [quote, setQuote] = useState<FleetQuote | null>(null);
  const [quoteError, setQuoteError] = useState(false);
  const [quoteTick, setQuoteTick] = useState(0);
  const [batch, setBatch] = useState<FleetBatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per wizard: a retried Provision returns the same batch.
  const [idempotencyKey] = useState(() => randomUUID());

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- template list for the owner org; stale responses are dropped.
  useEffect(() => {
    let active = true;
    client.fleet.templates.list(templateOwnerOrganizationId)
      .then((list) => { if (active) setTemplates(list); }, (failure: unknown) => {
        console.warn("[fleet] templates unavailable", failure instanceof Error ? failure.name : "UnknownError");
        if (active) setTemplates([]);
      });
    return () => { active = false; };
  }, [client, templateOwnerOrganizationId]);

  const assignees = useMemo(() => state.assign === "directory" ? members.slice(0, state.count).map((member) => ({ actorId: member.actorId })) : [], [members, state.assign, state.count]);

  // Price on the server whenever the inputs change on the plan or review step (debounced).
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the quote is a server computation keyed by the inputs; each change supersedes the last.
  useEffect(() => {
    if ((state.step !== "region" && state.step !== "review") || !state.templateId) return;
    let active = true;
    const templateId = state.templateId;
    const timer = setTimeout(() => {
      setQuoteError(false);
      client.fleet.quote(organizationId, { templateId, count: state.count, region: state.region, plan: state.plan, assignees })
        .then((next) => { if (active) setQuote(next); }, (failure: unknown) => {
          console.warn("[fleet] quote failed", failure instanceof Error ? failure.name : "UnknownError");
          if (active) setQuoteError(true);
        });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [assignees, client, organizationId, quoteTick, state.count, state.plan, state.region, state.step, state.templateId]);

  const createStarter = () => {
    setError(null);
    client.fleet.templates.create(templateOwnerOrganizationId, { name: "Starter template", body: STARTER_TEMPLATE })
      .then((template) => {
        setTemplates((current) => [...(current ?? []), template]);
        setState((current) => ({ ...current, templateId: template.templateId }));
      }, (failure: unknown) => {
        console.warn("[fleet] template creation failed", failure instanceof Error ? failure.name : "UnknownError");
        setError("Couldn't create the template. Only admins of your organization can.");
      });
  };

  const provision = () => {
    if (!quote) return;
    setBusy(true);
    setError(null);
    client.fleet.provision(organizationId, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey })
      .then(setBatch, (failure: unknown) => {
        console.warn("[fleet] provision failed", failure instanceof Error ? failure.name : "UnknownError");
        setError("The price or template changed. Review the new price.");
        setQuoteTick((value) => value + 1);
      })
      .finally(() => setBusy(false));
  };

  return (
    <div style={{ minHeight: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <div style={card} aria-label={`Provision computers for ${organizationName}`}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h1 style={{ fontSize: 17, margin: 0 }}>Provision computers for {organizationName}</h1>
          {fdeBadge ? <span style={{ ...muted, padding: "2px 6px", borderRadius: 4, border: "1px solid var(--matrix-border)" }}>{fdeBadge}</span> : null}
        </div>
        {batch ? <BatchResult batch={batch} organizationName={organizationName} /> : (
          <>
            <Steps step={state.step} />
            {state.step === "template" ? <TemplateStep templates={templates} state={state} setState={setState} onCreateStarter={createStarter} /> : null}
            {state.step === "computers" ? <ComputersStep state={state} setState={setState} organizationName={organizationName} memberCount={members.length} /> : null}
            {state.step === "region" || state.step === "review" ? (
              <div>
                {state.step === "region" ? <RegionPlanStep state={state} setState={setState} /> : <p style={{ ...muted, fontSize: 13 }}>Nothing is created until you press Provision.</p>}
                <CostPreview quote={quote} state={state} quoteError={quoteError} onRetry={() => setQuoteTick((value) => value + 1)} />
              </div>
            ) : null}
            {error ? <p role="alert" style={{ ...muted, marginTop: 10, fontSize: 13 }}>{error}</p> : null}
            <div style={{ ...row, marginTop: 18 }}>
              <Button variant="ghost" onClick={() => setState({ ...state, step: previousStep(state.step) })} disabled={state.step === "template"}>Back</Button>
              <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {quote && (state.step === "region" || state.step === "review") && quoteMatches(state, quote, Date.now()) ? <span style={muted}>{etaCopy(quote.etaMinutes, quote.count)}</span> : null}
                {state.step === "review"
                  ? <Button onClick={provision} disabled={busy || !canAdvance(state, quote, Date.now())}>{`Provision ${state.count} computers`}</Button>
                  : <Button onClick={() => setState({ ...state, step: nextStep(state.step) })} disabled={!canAdvance(state, quote, Date.now())}>{state.step === "region" ? "Review" : "Next"}</Button>}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
