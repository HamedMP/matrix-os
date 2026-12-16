/**
 * app.permissions, integration.status, org.apps, role.badge and install.status.
 * `app.permissions` only describes access: granting it is the host's install
 * review (spec → Protected core), so it draws no buttons at all.
 */
import type { CSSProperties } from "react";
import { appPermissionsManifest, installStatusManifest, integrationStatusManifest, orgAppsManifest, ROLES, roleBadgeManifest } from "../manifests/store.js";
import { SLUG } from "../manifests/app.js";
import { defineBlock } from "../manifest.js";
import { statusOf } from "../agent/status.js";
import { AppIcon } from "../app/AppIcon.js";
import { INTEGRATION_ID } from "../system/system.js";
import { rowKey, rowsOf } from "../format.js";
import { label, rowButton, solidButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, initial, num, record, text } from "../values.js";

const heading: CSSProperties = { margin: 0, fontSize: 15, fontWeight: 400 };

interface Item {
  title: string;
  detail: string;
}

/** A permission section may be one line of text or a list of `{ title, detail }`. */
function itemsOf(value: unknown): Item[] {
  if (typeof value === "string") return value ? [{ title: value.slice(0, 120), detail: "" }] : [];
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 20)
    .map((entry) => (typeof entry === "string" ? { title: entry.slice(0, 120), detail: "" } : { title: text(record(entry).title, 120) || text(record(entry).name, 120), detail: text(record(entry).detail, 160) || text(record(entry).summary, 160) }))
    .filter((item, index, items) => item.title && items.findIndex((other) => other.title === item.title) === index);
}

const PERMISSION_SECTIONS = [
  { key: "runsOn", title: "Where it runs" },
  { key: "scopes", title: "Permissions" },
  { key: "data", title: "Its data" },
  { key: "integrations", title: "Works with" },
] as const;

export const appPermissions = defineBlock({
  manifest: appPermissionsManifest,
  Component: ({ data }) => {
    const permissions = record(data.permissions);
    const sections = PERMISSION_SECTIONS.map((section) => ({ ...section, items: itemsOf(permissions[section.key]) })).filter((section) => section.items.length > 0);
    return (
      <section aria-label="Permissions" style={{ ...surface, display: "grid", gap: "calc(var(--space) * 2.5)" }}>
        {sections.map((section) => (
          <div key={section.key} style={{ display: "grid", gap: "var(--space)" }}>
            <h3 style={heading}>{section.title}</h3>
            <ul aria-label={section.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "calc(var(--space) * 1.25)" }}>
              {section.items.map((item) => (
                <li key={item.title} style={{ display: "grid", gap: 2, paddingInlineStart: "calc(var(--space) * 3)", borderInlineStart: "2px solid var(--ln)" }}>
                  <span style={{ fontSize: 14 }}>{item.title}</span>
                  {item.detail ? <span style={{ ...label, fontSize: 12 }}>{item.detail}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    );
  },
});

export const integrationStatus = defineBlock({
  manifest: integrationStatusManifest,
  Component: ({ props, data, emit }) => {
    const rows = rowsOf(data.integrations, 20);
    const connected = rows.filter((row) => row.connected === true).length;
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "var(--space)" }}>
          <h3 style={heading}>{props.title}</h3>
          <span style={{ ...label, fontSize: 12 }}>{`${connected} of ${rows.length} connected`}</span>
        </div>
        <ul aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {rows.map((row, index) => {
            const id = text(row.id, 80);
            const name = text(row.name, 40) || id;
            return (
              <li key={rowKey(row, index)} style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 60, borderBottom: index < rows.length - 1 ? "1px solid var(--ln)" : 0 }}>
                <span aria-hidden style={{ width: 32, height: 32, flex: "none", borderRadius: "var(--r1)", background: "var(--s3)", display: "grid", placeItems: "center", fontSize: 13 }}>{initial(name)}</span>
                <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 14 }}>{name}</span>
                  {text(row.summary, 80) ? <span style={{ ...label, fontSize: 12 }}>{text(row.summary, 80)}</span> : null}
                </span>
                {row.connected === true ? (
                  <span style={{ ...label, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>
                    <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: "var(--ok)" }} />
                    connected
                  </span>
                ) : INTEGRATION_ID.test(id) ? (
                  <button type="button" aria-label={`Connect ${name}`} onClick={() => emit("connect", { id })} style={solidButton}>Connect</button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {props.note ? <p style={{ ...label, fontFamily: "ui-monospace, monospace", fontSize: 12 }}>{props.note}</p> : null}
      </section>
    );
  },
});

const ROLE_TOKEN: Record<(typeof ROLES)[number], string> = { admin: "var(--ac)", editor: "var(--in)", member: "var(--ok)", viewer: "var(--mu)" };

function capitalised(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

/** A known role gets its theme colour; any other role is shown plainly. */
function RoleBadge({ role }: { role: string }) {
  const known = (ROLES as readonly string[]).includes(role.toLowerCase()) ? ROLE_TOKEN[role.toLowerCase() as (typeof ROLES)[number]] : null;
  return (
    <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 10, whiteSpace: "nowrap", background: "var(--s3)", color: known ?? "var(--mu)" }}>
      {capitalised(role)}
    </span>
  );
}

export const roleBadge = defineBlock({
  manifest: roleBadgeManifest,
  Component: ({ data }) => (
    <span role="status" style={{ display: "inline-flex" }}>
      <RoleBadge role={text(data.role, 40)} />
    </span>
  ),
});

const ORG_SECTIONS = [
  { key: "apps", title: "Org apps" },
  { key: "shared", title: "Shared with me" },
] as const;

export const orgApps = defineBlock({
  manifest: orgAppsManifest,
  Component: ({ node, data, emit }) => {
    const selectable = Boolean(node.actions?.open);
    const sections = ORG_SECTIONS.map((section) => ({ ...section, rows: rowsOf(data[section.key], 50) })).filter((section) => section.rows.length > 0);
    return (
      <section aria-label="Org apps" style={{ ...surface, display: "grid", gap: "calc(var(--space) * 2)" }}>
        {sections.map((section) => (
          <div key={section.key} style={{ display: "grid", gap: 2 }}>
            <h3 style={{ ...label, fontSize: 12, fontWeight: 400 }}>{section.title}</h3>
            <ul aria-label={section.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
              {section.rows.map((row, index) => {
                const name = text(row.name, 60);
                const slug = text(row.slug, 80);
                const role = text(row.role, 24);
                const content = (
                  <>
                    <span aria-hidden style={{ width: 20, height: 20, flex: "none", borderRadius: 6, background: colorFor(name) }} />
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                    {role ? <RoleBadge role={role} /> : <span style={{ ...label, fontSize: 12, fontFamily: "ui-monospace, monospace" }}>{text(row.from, 40)}</span>}
                  </>
                );
                return (
                  <li key={rowKey(row, index)}>
                    {selectable && SLUG.test(slug) ? (
                      <button type="button" aria-label={name || "Open app"} onClick={() => emit("open", { slug })} style={{ ...rowButton, paddingInline: 0, fontSize: 14 }}>{content}</button>
                    ) : (
                      <div style={{ ...rowButton, paddingInline: 0, fontSize: 14, cursor: "default" }}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
    );
  },
});

/** 0 to 1, or a percentage, as a whole percentage. */
function percentOf(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(Math.min(Math.max(value <= 1 ? value * 100 : value, 0), 100));
}

export const installStatus = defineBlock({
  manifest: installStatusManifest,
  Component: ({ node, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const install = record(data.install);
    const slug = SLUG.test(text(install.slug, 80)) ? text(install.slug, 80) : "";
    const name = text(install.name, 60) || "App";
    const status = statusOf(install.status);
    const step = num(install.step);
    const steps = num(install.steps);
    const percent = percentOf(num(install.progress));
    const error = text(install.error, 160);
    const computer = text(install.computer, 40);
    const line =
      status === "working" ? ["installing", step !== null && steps !== null ? `${step} of ${steps} steps` : ""].filter(Boolean).join(" · ")
      : status === "done" ? ["installed", computer ? `on ${computer}` : ""].filter(Boolean).join(" · ")
      : status === "failed" ? ["install failed", error].filter(Boolean).join(" · ")
      : statusWords[status];
    return (
      <article aria-label={name} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)" }}>
          <AppIcon slug={slug} name={name} size={40} />
          <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 15 }}>{name}</span>
            {status === "failed" ? <span role="alert" style={{ ...label, fontSize: 12, color: "var(--er)" }}>{line}</span> : <span style={{ ...label, fontSize: 12 }}>{line}</span>}
          </span>
          {status === "working" && percent !== null ? <span style={{ ...label, fontSize: 12 }}>{`${percent}%`}</span> : null}
          {status === "done" && slug && node.actions?.open ? <button type="button" aria-label={`Open ${name}`} onClick={() => emit("open", { slug })} style={solidButton}>Open</button> : null}
          {status === "failed" && slug && node.actions?.retry ? <button type="button" aria-label={`Retry ${name}`} onClick={() => emit("retry", { slug })} style={{ ...solidButton, border: "1px solid var(--ln2)", background: "transparent", color: "var(--tx)" }}>Retry</button> : null}
        </div>
        {status === "working" && percent !== null ? (
          <div role="progressbar" aria-label={`Installing ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} style={{ height: 4, borderRadius: 2, background: "var(--s3)", overflow: "hidden" }}>
            <span style={{ display: "block", height: "100%", width: `${percent}%`, background: "var(--tx)" }} />
          </div>
        ) : null}
      </article>
    );
  },
});
