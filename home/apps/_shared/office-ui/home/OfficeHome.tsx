/**
 * The Docs and Sheets home (Figma H.1 `3166:134394`, H.2 `3166:134864`):
 * header actions, the left nav, Continue where you left off, Pinned, the
 * Recent grid and the template strip. Data comes from `useOfficeHome`; this
 * component only renders and routes clicks.
 */
import { Clock, FolderOpen, Grid2x2, House, LayoutTemplate, Paperclip, Pin, PinOff, Play, Plus, RotateCw, Sparkles, Trash2, X, Laptop, HardDrive } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { OfficeHomeItem } from "../../matrix-os";
import { AppFrame } from "../AppFrame";
import { EmptyState } from "../Feedback";
import type { StartTemplate } from "../OfficeStartScreen";
import { cardLine, continueItem, continueLine, homeNavEntries, relativeTime, revisionChip, type HomeSection } from "./home-model";
import type { OfficeHomeState } from "./office-home-client";
import { useVisibleThumbnails } from "./office-home-thumbnails";
import { SkeletonThumb } from "./SkeletonThumb";
import { connectAppsHint } from "./connect";
import { EmptyHome, type EmptyHomeProps } from "./EmptyHome";
import { AskRabbitBox, type AskRabbitBoxProps } from "./AskRabbitBox";
import "./home.css";

const NAV_ICONS: Record<HomeSection, ReactNode> = {
  home: <House size={16} />, recent: <Clock size={16} />, pinned: <Paperclip size={16} />, shared: <Grid2x2 size={16} />,
  org: <Grid2x2 size={16} />, templates: <LayoutTemplate size={16} />, trash: <Trash2 size={16} />,
};

/** Skeletons appear only after 150 ms, so a fast load never flashes one (spec §4). */
function useDelayed(active: boolean, delayMs = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return undefined; }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

export interface OfficeHomeProps {
  appName: string;
  titleIcon: ReactNode;
  kind: "document" | "workbook";
  /** "New document" / "New workbook". */
  newLabel: string;
  /** "documents" / "workbooks", for empty and error copy. */
  noun: string;
  home: OfficeHomeState;
  templates: readonly StartTemplate[];
  /** The H.5 empty state, shown when the owner has no files yet. */
  empty: Omit<EmptyHomeProps, "disabled" | "secondary"> & { secondary?: EmptyHomeProps["secondary"] | "templates" };
  /** "Ask a rabbit" (HOME-7); the box is hidden without it. */
  askRabbit?: AskRabbitBoxProps;
  /** A banner above the content, such as an open error. */
  notice?: ReactNode;
  busy?: boolean;
  onOpen: (item: OfficeHomeItem) => void;
  /** Continue card: open at the anchor; `assistant` opens the Assistant panel too. Without it Resume opens the file. */
  onResume?: (item: OfficeHomeItem, assistant: boolean) => void;
  onOpenPicker: () => void;
  /** Extra ways to start, shown beside "Start from a template" (e.g. Docs' New from Markdown). */
  startActions?: ReadonlyArray<{ label: string; onClick: () => void }>;
  /** Source chips (H.1/H.2): open a file from this computer, and connect Drive. Each chip shows only with its handler. */
  sources?: { onThisComputer?: () => void; onConnectDrive?: () => void };
  onNew: () => void;
  onTemplate: (id: string) => void;
  now?: () => Date;
}

export function OfficeHome({ appName, titleIcon, kind, newLabel, noun, home, templates, empty, askRabbit, sources, startActions = [], notice, busy, onOpen, onResume, onOpenPicker, onNew, onTemplate, now = () => new Date() }: OfficeHomeProps) {
  const [section, setSection] = useState<HomeSection>("home");
  const [recentGrid, setRecentGrid] = useState<HTMLUListElement | null>(null);
  const at = now();
  const showSkeleton = useDelayed(home.status === "loading");
  const thumbKind = kind;
  const resume = continueItem(home.items);
  const thumbnails = useVisibleThumbnails(home.officeHome, home.items, section === "home" ? resume : null, recentGrid);
  const resumeThumb = resume ? thumbnails[resume.id] : null;
  const resumeRevisions = resume ? (resume.revisionCount ?? (resumeThumb?.kind === "document" ? resumeThumb.revisionCount : null)) : null;
  const resumeTracking = resume ? (resume.trackChanges ?? (resumeThumb?.kind === "document" ? resumeThumb.trackChanges : null)) : null;
  useEffect(() => {
    if (home.status === "ready" && typeof performance !== "undefined") performance.mark("office:home:interactive");
  }, [home.status]);

  const header = (
    <div className="oui-home__actions">
      <button type="button" className="oui-button" onClick={onOpenPicker} disabled={busy}><FolderOpen size={15} aria-hidden="true" /> Open…</button>
      <button type="button" className="oui-button oui-button--primary" onClick={onNew} disabled={busy}><Plus size={15} aria-hidden="true" /> {newLabel}</button>
    </div>
  );

  const nav = (
    <div className="oui-home__nav">
      <ul>
        {homeNavEntries(home.counts).map((entry) => (
          <li key={entry.id}>
            <button type="button" className="oui-home__nav-item" aria-current={section === entry.id ? "page" : undefined} onClick={() => setSection(entry.id)}>
              <span aria-hidden="true">{NAV_ICONS[entry.id]}</span>
              <span className="oui-home__nav-label">{entry.label}</span>
              {entry.count !== null && <span className="oui-home__nav-count">{entry.count}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  const conflictChip = (item: OfficeHomeItem) => home.conflicts.includes(item.id) && (
    <span className="oui-home__conflict" role="status">
      Changed elsewhere —{" "}
      <button type="button" className="oui-home__link" onClick={() => home.keepMine(item.id)}>keep mine</button> /{" "}
      <button type="button" className="oui-home__link" onClick={() => home.useTheirs(item.id)}>use theirs</button>
    </span>
  );

  const pinFailure = (item: OfficeHomeItem) => {
    const failure = home.pinFailures.find((entry) => entry.id === item.id);
    if (!failure) return null;
    return (
      <div className="oui-home__pin-failure" role="alert">
        <span>{failure.message}</span>
        <button type="button" className="oui-home__link" onClick={() => home.retryPin(item.id)}>Retry</button>
      </div>
    );
  };

  const card = (item: OfficeHomeItem) => (
    <li key={item.id} className="oui-home__card" data-state={item.state} data-thumbnail-id={item.id}>
      <button type="button" className="oui-home__card-open" onClick={() => onOpen(item)} disabled={item.state === "missing" || busy}
        aria-label={item.state === "missing" ? `${item.name}, file not found` : `Open ${item.name}`}>
        <span className="oui-home__card-thumb"><SkeletonThumb thumbnail={thumbnails[item.id]} kind={thumbKind} /></span>
        <span className="oui-home__card-name">{item.name}</span>
        <span className="oui-home__card-line">{item.state === "missing" ? "File not found" : cardLine(item, at)}</span>
      </button>
      <button type="button" className="oui-home__card-remove" aria-label={`Remove ${item.name} from Recent`} onClick={() => home.remove(item)}>
        <X size={14} />
      </button>
      <button type="button" className="oui-home__card-pin" aria-pressed={item.pinnedAt !== null} disabled={home.pinPending.includes(item.id)}
        aria-label={item.pinnedAt !== null ? `Unpin ${item.name}` : `Pin ${item.name}`} onClick={() => home.togglePin(item)}>
        {item.pinnedAt !== null ? <PinOff size={14} /> : <Pin size={14} />}
      </button>
      {conflictChip(item)}
      {pinFailure(item)}
    </li>
  );

  // The sources, also on an empty home, so a first-run owner can still open a local file.
  const sourceChips = (
    <div className="oui-home__sources" role="group" aria-label="Sources">
      <span className="oui-home__muted">Sources</span>
      {sources?.onThisComputer && (
        <button type="button" className="oui-home__source" onClick={sources.onThisComputer}><Laptop size={13} aria-hidden="true" /> This computer</button>
      )}
      <span className="oui-home__source is-active" aria-current="true"><House size={13} aria-hidden="true" /> Matrix home</span>
      {sources?.onConnectDrive && (
        <button type="button" className="oui-home__source" onClick={sources.onConnectDrive} title={connectAppsHint("Google Drive")}><HardDrive size={13} aria-hidden="true" /> Connect Drive</button>
      )}
    </div>
  );

  const recent = (
    <section className="oui-home__section" aria-labelledby="oui-home-recent">
      <div className="oui-home__section-head">
        <h2 id="oui-home-recent" className="oui-home__heading">Recent</h2>
        {sourceChips}
      </div>
      {home.status === "loading" ? (
        showSkeleton ? <ul className="oui-home__grid" aria-busy="true">{Array.from({ length: 5 }, (_, i) => <li key={i} className="oui-home__card oui-home__card--skeleton" />)}</ul> : <div className="oui-home__grid-placeholder" />
      ) : home.status === "error" && home.items.length === 0 ? (
        <EmptyState icon={<RotateCw />} headline={`Your recent ${noun} could not be loaded`} description="Nothing was changed. Try again in a moment." action={{ label: "Retry", onClick: home.reload }} />
      ) : home.items.length === 0 ? (
        home.status !== "stale" && <p className="oui-home__muted">{capitalize(noun)} you open or create appear here.</p>
      ) : (
        <>
          <ul ref={setRecentGrid} className="oui-home__grid">{home.items.map(card)}</ul>
          {home.moreFailed === "recent" && <p className="oui-home__muted" role="alert">Couldn&apos;t load more.</p>}
          {home.hasMore.recent && <button type="button" className="oui-button oui-button--ghost oui-home__more" onClick={() => home.loadMore("recent")}>{home.moreFailed === "recent" ? "Retry" : "Show more"}</button>}
        </>
      )}
    </section>
  );

  const pinned = (
    <section className="oui-home__pinned" aria-labelledby="oui-home-pinned">
      <h2 id="oui-home-pinned" className="oui-home__heading">Pinned</h2>
      {home.pinned.length === 0 ? (
        <p className="oui-home__muted">{home.status === "ready" ? "Pin a file to keep it here." : " "}</p>
      ) : (
        <ul className="oui-home__pin-list">
          {home.pinned.map((item) => (
            <li key={item.id}>
              <button type="button" className="oui-home__pin-row" onClick={() => onOpen(item)} disabled={item.state === "missing" || busy}>
                <Paperclip size={14} aria-hidden="true" />
                <span className="oui-home__pin-name">{item.name}</span>
                <span className="oui-home__muted">{relativeTime(item.pinnedAt as string, at)}</span>
              </button>
              {(section === "pinned" || !home.items.some((recentItem) => recentItem.id === item.id)) && (
                <>{conflictChip(item)}{pinFailure(item)}</>
              )}
            </li>
          ))}
        </ul>
      )}
      {home.moreFailed === "pinned" && <p className="oui-home__muted" role="alert">Couldn&apos;t load more pinned files.</p>}
      {home.hasMore.pinned && <button type="button" className="oui-button oui-button--ghost oui-home__more" onClick={() => home.loadMore("pinned")}>{home.moreFailed === "pinned" ? "Retry" : "Show more pinned"}</button>}
    </section>
  );

  const resumeCard = resume && (
    <section className="oui-home__continue" aria-labelledby="oui-home-continue">
      <span className="oui-home__continue-thumb"><SkeletonThumb thumbnail={resumeThumb} kind={thumbKind} /></span>
      <div className="oui-home__continue-body">
        <p id="oui-home-continue" className="oui-home__eyebrow">Continue where you left off</p>
        <h2 className="oui-home__continue-name">{resume.name}</h2>
        <p className="oui-home__muted">{continueLine(resume, at)}</p>
        <div className="oui-home__chips">
          {revisionChip(resumeRevisions) && <span className="oui-home__chip oui-home__chip--info">{revisionChip(resumeRevisions)}</span>}
          {resumeTracking && <span className="oui-home__chip oui-home__chip--success">Track changes on</span>}
        </div>
        <div className="oui-home__continue-actions">
          <button type="button" className="oui-button oui-button--primary" onClick={() => (onResume ? onResume(resume, false) : onOpen(resume))} disabled={busy}><Play size={14} aria-hidden="true" /> Resume</button>
          {onResume && <button type="button" className="oui-button oui-button--ghost" onClick={() => onResume(resume, true)} disabled={busy}><Sparkles size={14} aria-hidden="true" /> Open the Assistant</button>}
        </div>
      </div>
    </section>
  );

  const templateStrip = (
    <section className="oui-home__section" aria-labelledby="oui-home-templates">
      <div className="oui-home__section-head">
        <h2 id="oui-home-templates" className="oui-home__heading">Start from a template</h2>
        {startActions.length > 0 && (
          <div className="oui-home__actions">
            {startActions.map((action) => <button key={action.label} type="button" className="oui-button oui-button--ghost" onClick={action.onClick} disabled={busy}>{action.label}</button>)}
          </div>
        )}
      </div>
      <ul className="oui-home__templates">
        {(section === "templates" ? templates : templates.slice(0, 6)).map((template) => (
          <li key={template.id}>
            <button type="button" className="oui-template" onClick={() => onTemplate(template.id)} disabled={busy}>
              <span className="oui-template__page">{template.preview}</span>
              <span className="oui-template__label">{template.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <AppFrame className="oui-frame--office-home" title={appName} titleIcon={titleIcon} titleActions={header} leftRail={nav} leftRailLabel={`${appName} home`}>
      <div className="oui-home" data-section={section}>
        {notice}
        <div className="oui-home__live" aria-live="polite">
          {home.status === "stale" && (
            <div className="oui-home__undo" role="status" aria-label="Recent files could not be refreshed">
              <span>Couldn’t refresh recent files.{home.asOf && <> Last checked <time dateTime={home.asOf}>{relativeTime(home.asOf, at)}</time>.</>}</span>
              <button type="button" className="oui-button oui-button--ghost" onClick={home.reload}>Retry</button>
            </div>
          )}
          {home.removed && (
            <div className="oui-home__undo" role="status">
              <span>Removed {home.removed.name} from Recent</span>
              <button type="button" className="oui-button oui-button--ghost" onClick={home.undoRemove}>Undo</button>
            </div>
          )}
          {home.removeFailed && !home.removed && (
            <div className="oui-home__undo" role="alert">
              <span>{home.removeFailed}</span>
              <button type="button" className="oui-button oui-button--ghost" onClick={home.dismissRemoved}>Dismiss</button>
            </div>
          )}
        </div>
        {section === "home" && home.status === "ready" && home.items.length === 0 && home.pinned.length === 0 ? (
          <>
            {/* H.5: the card's "or ask a rabbit" opens the same editable request as a populated home. */}
            <EmptyHome
              {...empty}
              secondary={empty.secondary === "templates" ? { label: "Templates", onClick: () => setSection("templates") } : empty.secondary}
              disabled={busy}
              {...(askRabbit && !askRabbit.unavailable ? { rabbit: <AskRabbitBox {...askRabbit} /> } : {})}
            />
            {sourceChips}
          </>
        ) : section === "home" && (
          <>
            {askRabbit && <AskRabbitBox {...askRabbit} />}
            {(resumeCard || home.pinned.length > 0) && <div className="oui-home__top">{resumeCard}{pinned}</div>}
            {recent}
            {templateStrip}
          </>
        )}
        {section === "recent" && recent}
        {section === "pinned" && pinned}
        {section === "templates" && templateStrip}
      </div>
    </AppFrame>
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
