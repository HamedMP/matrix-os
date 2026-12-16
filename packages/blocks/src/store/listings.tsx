/** store.hero, store.categories, app.card, version.history and review.list. Ratings, installs and counts come from data. */
import type { CSSProperties } from "react";
import { appCardManifest, reviewListManifest, storeCategoriesManifest, storeHeroManifest, versionHistoryManifest } from "../manifests/store.js";
import { SLUG } from "../manifests/app.js";
import { defineBlock } from "../manifest.js";
import { AppIcon } from "../app/AppIcon.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, solidButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, initial, num, record, text } from "../values.js";

const ghostButton: CSSProperties = { ...solidButton, border: "1px solid var(--ln2)", background: "transparent", color: "var(--tx)" };

const chip: CSSProperties = { ...label, fontSize: 12, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" };

/** A store listing's slug, only when it is safe to act on. */
function slugOf(value: unknown): string {
  const slug = text(value, 80);
  return SLUG.test(slug) ? slug : "";
}

function compact(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function Rating({ value }: { value: number }) {
  const shown = Math.min(Math.max(value, 0), 5).toFixed(1);
  return <span role="img" aria-label={`Rated ${shown} out of 5`}><span aria-hidden>★ </span>{shown}</span>;
}

export const storeHero = defineBlock({
  manifest: storeHeroManifest,
  Component: ({ node, props, data, emit }) => {
    const listing = record(data.listing);
    const slug = slugOf(listing.slug);
    const name = text(listing.name, 60) || "App";
    const author = text(listing.author, 40);
    const integrations = rowsOf(listing.integrations, 6).map((row) => ({ name: text(row.name, 30), connected: row.connected === true })).filter((row) => row.name);
    return (
      <section aria-label={name} style={{ ...surface, background: "var(--acs)", padding: "calc(var(--space) * 4)", display: "flex", gap: "calc(var(--space) * 3)", alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ display: "grid", gap: "calc(var(--space) * 1.5)", flex: "1 1 280px", minWidth: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {props.badge ? <span style={{ ...chip, background: "var(--tx)", color: "var(--bg)" }}>{props.badge}</span> : null}
            {author ? <span style={chip}>{`Made by ${author}`}</span> : null}
          </div>
          <h2 style={{ margin: 0, fontSize: 36, fontWeight: 300, lineHeight: 1.1 }}>{name}</h2>
          {text(listing.summary, 240) ? <p style={{ ...quiet, color: "var(--tx)", maxWidth: 420 }}>{text(listing.summary, 240)}</p> : null}
          {integrations.length > 0 ? (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ ...label, fontSize: 12 }}>Works with</span>
              <ul aria-label="Works with" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", gap: 6, flexWrap: "wrap" }}>
                {integrations.map((integration) => <li key={integration.name} style={chip}>{integration.connected ? `${integration.name} · connected` : integration.name}</li>)}
              </ul>
            </div>
          ) : null}
          <div style={{ display: "flex", gap: "var(--space)" }}>
            {node.actions?.get && slug ? <button type="button" aria-label={`Get ${name}`} onClick={() => emit("get", { slug })} style={solidButton}>Get</button> : null}
            {node.actions?.open && slug ? <button type="button" onClick={() => emit("open", { slug })} style={ghostButton}>See details</button> : null}
          </div>
        </div>
        <span style={{ flex: "none", padding: "calc(var(--space) * 3)", borderRadius: "var(--r4)", background: "var(--s1)" }}>
          <AppIcon slug={slug} name={name} size={96} />
        </span>
      </section>
    );
  },
});

export const storeCategories = defineBlock({
  manifest: storeCategoriesManifest,
  Component: ({ node, props, data, emit }) => {
    const selectable = Boolean(node.actions?.select);
    const categories = rowsOf(data.categories, 24).map((row) => ({ id: text(row.id, 80), name: text(row.name, 30) })).filter((row) => row.id && row.name);
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
          <span style={{ ...label, fontSize: 12 }}>{`all ${categories.length}`}</span>
        </div>
        <ul aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: "var(--space)" }}>
          {categories.map((category) => {
            const content = (
              <>
                <span aria-hidden style={{ width: 32, height: 32, borderRadius: "var(--r1)", background: colorFor(category.name), color: "var(--bg)", display: "grid", placeItems: "center", fontSize: 13 }}>{initial(category.name)}</span>
                <span style={{ fontSize: 13 }}>{category.name}</span>
              </>
            );
            const style: CSSProperties = { display: "grid", justifyItems: "center", gap: 6, width: "100%", minHeight: 88, padding: "var(--space)", borderRadius: "var(--r2)", border: "1px solid var(--ln)", background: "var(--s2)", color: "var(--tx)", font: "inherit", cursor: "pointer", alignContent: "center" };
            return (
              <li key={category.id}>
                {selectable ? (
                  <button type="button" aria-label={category.name} onClick={() => emit("select", { id: category.id })} style={style}>{content}</button>
                ) : (
                  <div style={{ ...style, cursor: "default" }}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    );
  },
});

export const appCard = defineBlock({
  manifest: appCardManifest,
  Component: ({ node, data, emit }) => {
    const { locale } = useBlockTheme();
    const app = record(data.app);
    const slug = slugOf(app.slug);
    const name = text(app.name, 60) || "App";
    const rating = num(app.rating);
    const installs = num(app.installs);
    return (
      <article aria-label={name} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", gap: "calc(var(--space) * 1.5)", alignItems: "flex-start" }}>
          <AppIcon slug={slug} name={name} size={48} />
          <span style={{ display: "grid", flex: 1, minWidth: 0, gap: 2 }}>
            {node.actions?.open && slug ? (
              <button type="button" onClick={() => emit("open", { slug })} style={{ minHeight: 44, padding: 0, border: 0, background: "transparent", color: "var(--tx)", font: "inherit", fontSize: 16, textAlign: "start", cursor: "pointer" }}>{name}</button>
            ) : (
              <span style={{ fontSize: 16 }}>{name}</span>
            )}
            {text(app.summary, 120) ? <span style={{ ...label, fontSize: 13 }}>{text(app.summary, 120)}</span> : null}
          </span>
          {node.actions?.get && slug ? <button type="button" aria-label={`Get ${name}`} onClick={() => emit("get", { slug })} style={{ ...solidButton, background: "var(--s3)", color: "var(--tx)" }}>Get</button> : null}
        </div>
        <div style={{ ...label, fontSize: 12, display: "flex", gap: "var(--space)", borderTop: "1px solid var(--ln)", paddingTop: "var(--space)" }}>
          <span style={{ flex: 1, minWidth: 0 }}>{text(app.author, 40)}</span>
          {rating !== null ? <Rating value={rating} /> : null}
          {installs !== null ? <span>{`${compact(installs, locale)} installs`}</span> : null}
        </div>
      </article>
    );
  },
});

export const versionHistory = defineBlock({
  manifest: versionHistoryManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const current = text(data.current, 24);
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
        <ol aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {rowsOf(data.versions, props.max).map((row, index) => {
            const version = text(row.version, 24);
            const isCurrent = Boolean(current) && version === current;
            return (
              <li key={rowKey(row, index)} aria-current={isCurrent ? "true" : undefined} style={{ display: "flex", gap: "calc(var(--space) * 1.5)", padding: "calc(var(--space) * 1.25) 0", borderBottom: "1px solid var(--ln)" }}>
                <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 13, minWidth: 32 }}>{version}</span>
                <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 14 }}>{text(row.summary, 120)}</span>
                  <span style={{ ...label, fontSize: 12 }}>{formatValue(row.date, "date:MMM d", theme)}</span>
                </span>
                {isCurrent ? <span style={{ ...chip, color: "var(--ok)", alignSelf: "start" }}>current</span> : null}
              </li>
            );
          })}
        </ol>
      </section>
    );
  },
});

export const reviewList = defineBlock({
  manifest: reviewListManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const rating = num(data.rating);
    const count = num(data.count);
    const summary = [rating !== null ? Math.min(Math.max(rating, 0), 5).toFixed(1) : "", count !== null ? formatValue(count, "number", theme) : ""].filter(Boolean).join(" · ");
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
          {summary ? <span style={{ ...label, fontSize: 12 }}><span aria-hidden>★ </span><span>{summary}</span></span> : null}
        </div>
        <ul aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {rowsOf(data.reviews, props.max).map((row, index) => {
            const stars = Math.min(Math.max(Math.round(num(row.rating) ?? 0), 0), 5);
            return (
              <li key={rowKey(row, index)} style={{ display: "grid", gap: 4, padding: "calc(var(--space) * 1.25) 0", borderBottom: "1px solid var(--ln)" }}>
                <span style={{ display: "flex", alignItems: "center", gap: "var(--space)", fontSize: 13 }}>
                  <span>{text(row.author, 40)}</span>
                  <span role="img" aria-label={`${stars} out of 5 stars`} style={{ color: "var(--ac2)", letterSpacing: 1 }}>{"★".repeat(stars)}</span>
                  <span style={{ ...label, fontSize: 12, marginInlineStart: "auto" }}>{formatValue(row.at, "ago", theme)}</span>
                </span>
                <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>{text(row.text, 600)}</p>
              </li>
            );
          })}
        </ul>
      </section>
    );
  },
});
