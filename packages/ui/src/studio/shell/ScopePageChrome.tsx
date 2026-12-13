import { PlaceTitle, type RenamePlace } from "./PlaceTitle.js";
import { Fragment, type ReactNode } from "react";

/** The scope pages' shared chrome (Figma 97.3, 97.5): breadcrumbs, the header, and titled cards. */

/** "Home › Spaces › factory": the last crumb is the page. */
export function ScopeCrumbs({ trail }: { trail: readonly string[] }) {
  return (
    <nav className="st-scope-crumbs" aria-label="Breadcrumb">
      {trail.map((crumb, index) => (
        // The path up to this crumb is its identity (a space may be named "Home").
        <Fragment key={trail.slice(0, index + 1).join("\u0000")}>
          {index > 0 ? <span className="st-scope-crumb-sep" aria-hidden>›</span> : null}
          <span aria-current={index === trail.length - 1 ? "page" : undefined}>{crumb}</span>
        </Fragment>
      ))}
    </nav>
  );
}

export function ScopeHeader({ lead, title, subline, actions, renameSpace }: { renameSpace?: RenamePlace; lead: ReactNode; title: string; subline: string; actions?: ReactNode }) {
  return (
    <header className="st-scope-header">
      <span className="st-scope-lead">{lead}</span>
      <div className="st-scope-heading">
        <PlaceTitle className="st-scope-title" title={title} kind="Space" rename={renameSpace}/>
        <p className="st-scope-subline">{subline}</p>
      </div>
      {actions ? <div className="st-scope-header-actions">{actions}</div> : null}
    </header>
  );
}

/** A titled card; `aside` sits at the title's right ("Then by: status"). */
export function ScopeCard({ title, count, aside, children }: { title: string; count?: number; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="st-scope-card" aria-label={title}>
      <h2 className="st-scope-card-title">
        <span>{title}</span>
        {count === undefined ? null : <span className="st-scope-count">{count}</span>}
        {aside ? <span className="st-scope-card-aside">{aside}</span> : null}
      </h2>
      {children}
    </section>
  );
}

/** One fact line in a side card: a glyph, a label and a quiet detail, optionally an action at the right. */
export function ScopeFact({ icon, label, detail, action }: { icon?: ReactNode; label: string; detail?: string; action?: ReactNode }) {
  return (
    <li className="st-scope-fact">
      {icon ? <span className="st-scope-fact-icon" aria-hidden>{icon}</span> : null}
      <span className="st-scope-fact-text">
        <span className="st-scope-fact-label">{label}</span>
        {detail ? <span className="st-scope-fact-detail">{detail}</span> : null}
      </span>
      {action}
    </li>
  );
}
