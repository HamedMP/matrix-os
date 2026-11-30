"use client";

import { Check, Cpu, Info, Laptop, Sparkles, KeyRound } from "lucide-react";
import type { AccessSource, FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import { Input } from "../../Input.js";
import { EmployeeAvatar, RoleTile } from "../primitives.js";
import { HARNESS_LABEL, modelLabel, type RoleMeta } from "../team-model.js";

export const HIRE_NAME_MAX = 60;
export const HIRE_TITLE_MAX = 60;

export function RoleStep({ roles, meta, chosen, onToggle, onDescribe }: {
  roles: readonly FactoryFileSummary[]; meta: Readonly<Record<string, RoleMeta>>; chosen: readonly string[];
  onToggle(roleId: string, on: boolean): void; onDescribe?(): void;
}) {
  if (roles.length === 0) {
    return <div className="ct-note"><Info size={16} aria-hidden style={{ flexShrink: 0, marginTop: 1 }} />
      <span>There are no valid roles yet. Describe the roles your team needs in Chat, then come back to hire.
        {onDescribe ? <> <button type="button" className="ct-link" style={{ height: 22, padding: "0 4px" }} onClick={onDescribe}>Describe roles in Chat</button></> : null}
      </span>
    </div>;
  }
  const picked = new Set(chosen);
  return <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
    <legend className="ct-quiet" style={{ marginBottom: 10, fontSize: 13 }}>Pick one or more roles. You can change their versions later.</legend>
    <div className="ct-choices">
      {roles.map((role) => {
        const details = meta[role.id];
        return <label key={role.id} className="ct-choice">
          <input type="checkbox" checked={picked.has(role.id)} onChange={(event) => onToggle(role.id, event.target.checked)} />
          <RoleTile roleId={role.id} />
          <span className="ct-choice__body">
            <span className="ct-choice__title">{role.name}</span>
            <span className="ct-choice__text">{details?.description ?? (role.origin === "shipped" ? "Shipped with Matrix." : "Written in Chat.")}</span>
            <span className="ct-choice__chips">
              {details?.harness ? <span className="ct-chip">{HARNESS_LABEL[details.harness]}</span> : null}
              {details ? <span className="ct-chip">{modelLabel(details.model)}</span> : null}
              <span className="ct-chip ct-mono">v{role.version}</span>
            </span>
          </span>
          <span className="ct-choice__check" aria-hidden><Check size={12} strokeWidth={3} /></span>
        </label>;
      })}
    </div>
  </fieldset>;
}

export function NameStep({ name, title, suggestions, onName, onTitle }: {
  name: string; title: string; suggestions: readonly string[]; onName(name: string): void; onTitle(title: string): void;
}) {
  const shown = name.trim() || suggestions[0] || "New hire";
  return <div className="ct-section" style={{ gap: 16 }}>
    <div className="ct-namer">
      <EmployeeAvatar name={shown} size={64} />
      <Input id="ct-hire-name" label="Name" value={name} maxLength={HIRE_NAME_MAX} autoComplete="off" placeholder={suggestions[0] ? `For example ${suggestions[0]}` : undefined}
        className="flex-1" onChange={(event) => onName(event.target.value)} />
    </div>
    <label htmlFor="ct-hire-title" className="ct-section" style={{ gap: 6, fontSize: 13, color: "var(--ct-ink-2)" }}>Title (optional)
      <input id="ct-hire-title" className="ct-field" value={title} maxLength={HIRE_TITLE_MAX} autoComplete="off" placeholder="For example Senior engineer"
        onChange={(event) => onTitle(event.target.value)} />
    </label>
    {suggestions.length ? <div className="ct-section" style={{ gap: 8 }}>
      <span className="ct-section__label">Suggestions</span>
      <div className="ct-suggest">
        {suggestions.map((suggestion) => <button key={suggestion} type="button" aria-pressed={name.trim() === suggestion} onClick={() => onName(suggestion)}>{suggestion}</button>)}
      </div>
    </div> : null}
    <p className="ct-muted" style={{ fontSize: 12 }}>The name appears on the board, in pull requests and in Slack and Linear threads. The avatar comes from the name; you can upload a photo later.</p>
  </div>;
}

// The platform refuses Matrix AI hires until factory computers can use the relay (ENG-622).
const ACCESS: readonly { id: AccessSource; title: string; text: string; points: readonly string[]; icon: typeof Sparkles; disabled?: boolean }[] = [
  {
    id: "matrix_ai", title: "Matrix AI credits", icon: Sparkles, text: "Not available for employees yet.", disabled: true,
    points: ["No sign-in on their computer", "Cost is metered for every run", "Stops when your credit runs out"],
  },
  {
    id: "own_login", title: "Your Claude or Codex login", icon: KeyRound, text: "Uses the plan you already pay for.",
    points: ["Sign in once on their computer", "Cost shows as an estimate", "Your plan's limits apply"],
  },
];

export function AccessStep({ access, onAccess }: { access: AccessSource; onAccess(access: AccessSource): void }) {
  return <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
    <legend className="ct-quiet" style={{ marginBottom: 10, fontSize: 13 }}>Choose how this employee pays for its model. You can change it later.</legend>
    <div className="ct-choices">
      {ACCESS.map((option) => <label key={option.id} className="ct-choice">
        <input type="radio" name="ct-hire-access" value={option.id} checked={access === option.id} disabled={option.disabled} onChange={() => onAccess(option.id)} />
        <span className="ct-choice__body">
          <span className="ct-choice__title"><option.icon size={16} aria-hidden />{option.title}</span>
          <span className="ct-choice__text">{option.text}</span>
          <ul className="ct-choice__list">{option.points.map((point) => <li key={point}><span aria-hidden>·</span>{point}</li>)}</ul>
        </span>
        <span className="ct-choice__check" aria-hidden><Check size={12} strokeWidth={3} /></span>
      </label>)}
    </div>
  </fieldset>;
}

export function PlaceStep({ local, localMode, onLocal }: { local: boolean; localMode: boolean; onLocal(local: boolean): void }) {
  return <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
    <legend className="ct-quiet" style={{ marginBottom: 10, fontSize: 13 }}>Each employee works on one computer, one stage at a time.</legend>
    <div className="ct-choices">
      <label className="ct-choice">
        <input type="radio" name="ct-hire-place" checked={!local} onChange={() => onLocal(false)} />
        <span className="ct-choice__body">
          <span className="ct-choice__title"><Cpu size={16} aria-hidden />Factory computer</span>
          <span className="ct-choice__text">Their own isolated computer with 16 GB of memory, added to your account. Your files stay on your main computer.</span>
        </span>
        <span className="ct-choice__check" aria-hidden><Check size={12} strokeWidth={3} /></span>
      </label>
      {localMode ? <label className="ct-choice">
        <input type="radio" name="ct-hire-place" checked={local} onChange={() => onLocal(true)} />
        <span className="ct-choice__body">
          <span className="ct-choice__title"><Laptop size={16} aria-hidden />This computer</span>
          <span className="ct-choice__text">Local test mode. Runs here in interactive mode, for trying the factory before adding computers.</span>
        </span>
        <span className="ct-choice__check" aria-hidden><Check size={12} strokeWidth={3} /></span>
      </label> : null}
    </div>
  </fieldset>;
}

export function ReviewStep({ name, title, roleNames, access, local }: { name: string; title?: string; roleNames: readonly string[]; access: AccessSource; local: boolean }) {
  return <div className="ct-review">
    <div className="ct-review__hero">
      <EmployeeAvatar name={name} size={56} />
      <span className="ct-section" style={{ gap: 2 }}>
        <span style={{ fontSize: 18, lineHeight: "25px", fontWeight: 600 }}>{name}</span>
        <span className="ct-quiet" style={{ fontSize: 13 }}>{title || roleNames.join(" and ")}</span>
      </span>
    </div>
    <div className="ct-review__row"><span>Roles</span><span>{roleNames.join(", ")}</span></div>
    <div className="ct-review__row"><span>Thinks with</span><span>{access === "matrix_ai" ? "Matrix AI credits" : "Own Claude or Codex login"}</span></div>
    <div className="ct-review__row"><span>Works on</span><span>{local ? "This computer (local test mode)" : "A new factory computer"}</span></div>
    <p className="ct-muted" style={{ padding: "8px 10px", fontSize: 12 }}>
      {local ? "They start right away." : "Setting up a computer takes a few minutes."}
      {access === "own_login" ? ` After that, sign ${name} in from their terminal.` : ""}
    </p>
  </div>;
}
