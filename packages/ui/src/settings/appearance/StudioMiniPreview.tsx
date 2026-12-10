/**
 * Figma 3g.13 Live preview: a miniature Studio (3b.1) with rail, sidebar, tabs, an editor and a terminal pane. Every
 * colour is a live Studio token (styles in settings.css), so it shows the chosen palette, accent and mode.
 */
export function StudioMiniPreview() {
  const lines = [70, 46, 82, 58, 38, 64, 50];
  return (
    <div className="mx-mini-studio" role="img" aria-label="Studio preview">
      <div className="mx-mini-studio__rail">{[0, 1, 2, 3, 4].map((dot) => <span key={dot} />)}</div>
      <div className="mx-mini-studio__sidebar">
        <span className="mx-mini-studio__search" />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => <span key={row} className="mx-mini-studio__row" data-active={row === 2 ? "" : undefined} />)}
      </div>
      <div className="mx-mini-studio__main">
        <div className="mx-mini-studio__tabs">{[0, 1, 2].map((tab) => <span key={tab} data-active={tab === 0 ? "" : undefined} />)}</div>
        <div className="mx-mini-studio__panes">
          <div className="mx-mini-studio__editor">{lines.map((width, index) => <span key={index} style={{ width: `${width}%` }} />)}</div>
          <div className="mx-mini-studio__terminal">{lines.slice(0, 4).map((width, index) => <span key={index} style={{ width: `${width - 10}%` }} />)}<i /></div>
        </div>
        <div className="mx-mini-studio__statusbar"><span /><span /></div>
      </div>
    </div>
  );
}
