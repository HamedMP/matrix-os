import { EMPTY_TILES, type EmptyTileKind } from "./empty-tiles-copy.js";


export function EmptyTile({ kind, onAction, actionDisabledReason }: { kind: EmptyTileKind; onAction?: () => void; actionDisabledReason?: string }) {
  const tile = EMPTY_TILES[kind];
  const Icon = tile.icon;
  return (
    <section className="mdisc-empty" aria-label={tile.title}>
      <span className="mdisc-empty-eyebrow">{tile.eyebrow}</span>
      <div className="mdisc-empty-body">
        <span className="mdisc-empty-icon"><Icon size={16} aria-hidden="true" /></span>
        <strong>{tile.title}</strong>
        <p>{tile.body}</p>
      </div>
      {onAction ? (
        <button type="button" className="mdisc-button mdisc-button-dark" onClick={onAction}>{tile.cta}</button>
      ) : (
        <button type="button" className="mdisc-button mdisc-button-dark" disabled title={actionDisabledReason ?? "Coming in a later update"}>{tile.cta}</button>
      )}
    </section>
  );
}
