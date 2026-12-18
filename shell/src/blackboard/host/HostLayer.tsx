"use client";

/**
 * The host layer (spec 2797 → Host-drawn surfaces). Views and the app frames
 * inside them render in one isolated, paint-contained frame at
 * the surface's views layer (`SHELL_Z_INDEX.blackboardViews` on Web); the
 * protected core (composer, system button, `compose.ask` questions, trust
 * prompts) renders in a sibling layer above it at the surface's host layer
 * (`SHELL_Z_INDEX.blackboardHost` on Web). Because the frame is its own stacking
 * context, no z-index a view spec or an app sets can draw over the host. While
 * a trust prompt is open the frame is inert, so only the host's prompt can
 * answer it. Safe mode's shortcut and banner live here too, so every board
 * state has them.
 */
import type { CSSProperties, ReactNode } from "react";
import { Composer, type ComposerProps } from "./Composer";
import { EmptyBoard } from "./EmptyBoard";
import { useBlackboardHost } from "./host-context";
import { SafeModeBanner, useSafeModeShortcut } from "./SafeMode";
import { SystemButton, type SystemPlaces } from "./SystemButton";
import { TrustPrompt } from "./TrustPrompt";
import type { StarterSpaceId, SuggestedAppId, TrustAnswer, TrustRequest } from "./types";

const VIEWS_STYLE: CSSProperties = { isolation: "isolate", contain: "layout paint" };
/** Every anchor but the default bottom-center moves the dock (composer style, rung 1). */
const DOCK_ANCHORS = new Set(["bottom-left", "bottom-right", "top-center", "center", "left", "right"]);

export interface HostLayerProps extends Omit<ComposerProps, "below"> {
  /** No view yet: the composer sits centred with the empty board's suggestions. */
  empty: boolean;
  views?: ReactNode;
  trust?: TrustRequest | null;
  onTrustAnswer?(id: string, answer: TrustAnswer): void;
  /** Defaults to sending the suggestion as a request. */
  onSuggestion?(words: string): void;
  onStarter?(id: StarterSpaceId): void;
  /** Adds a suggested app (Notes, Tasks, ...) as the owner's view. */
  onSuggestedApp?(id: SuggestedAppId): void;
  /** A starter space or suggested app is being copied in: the suggestions wait. */
  starting?: boolean;
  /** Host-drawn context menu for a block ("Change with Matrix"). */
  menu?: ReactNode;
  /** Views the system button can open (Chats, back home). */
  places?: SystemPlaces;
  /** Opens Versions from the system button; left out while there is no view. */
  onVersions?(): void;
  onConversation?(): void;
  /** Publishes the open view from the system button; left out while there is no view. */
  onPublish?(visibility: "link" | "gallery"): void;
  /** Host-drawn recovery panel (Versions), above every view. */
  panel?: ReactNode;
}

/** The empty board's suggestions; they wait while Matrix works or a starter is copied in. */
const ignore = () => undefined;

function BoardSuggestions({ phase, starting, onSuggestion, onStarter, onSuggestedApp }: Pick<HostLayerProps, "phase" | "starting" | "onStarter" | "onSuggestedApp"> & { onSuggestion(words: string): void }) {
  const busy = starting || phase.kind === "thinking" || phase.kind === "listening";
  return <EmptyBoard disabled={busy} onSuggestion={onSuggestion} onStarter={onStarter ?? ignore} onSuggestedApp={onSuggestedApp ?? ignore} />;
}

export function HostLayer({ empty, views, trust, onTrustAnswer, onSuggestion, onStarter, onSuggestedApp, starting = false, menu, places, onVersions, onConversation, onPublish, panel, ...composer }: HostLayerProps) {
  useSafeModeShortcut();
  const { layers } = useBlackboardHost();
  const prompting = Boolean(trust && onTrustAnswer);
  const anchor = composer.settings.style?.anchor;
  return (
    <div className="bb-root">
      <div
        data-blackboard-views=""
        className="bb-views"
        style={{ ...VIEWS_STYLE, zIndex: layers.views }}
        inert={prompting || undefined}
        aria-hidden={prompting || undefined}
      >
        {views}
      </div>
      <div data-blackboard-host="" data-host-surface="host" className="bb-host" style={{ zIndex: layers.host }}>
        {empty ? null : <div className="bb-scrim" aria-hidden />}
        <SystemButton onVersions={onVersions} onConversation={onConversation} places={places} onPublish={onPublish} />
        <SafeModeBanner />
        {menu}
        {panel}
        <div
          className="bb-dock"
          data-placement={empty ? "center" : "bottom"}
          data-anchor={!empty && anchor && DOCK_ANCHORS.has(anchor) ? anchor : undefined}
          data-orb={composer.settings.style?.orb}
        >
          <Composer
            key={composer.settings.rest}
            {...composer}
            below={empty ? (
              <BoardSuggestions phase={composer.phase} starting={starting} onSuggestion={onSuggestion ?? composer.onSubmit} onStarter={onStarter} onSuggestedApp={onSuggestedApp} />
            ) : null}
          />
        </div>
        {trust && onTrustAnswer ? (
          <div className="bb-trust-layer">
            <TrustPrompt request={trust} onAnswer={onTrustAnswer} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
