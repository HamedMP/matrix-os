/**
 * Figma 3g.13 Live preview: a scaled-down Studio (3b.1) with real text — rail, sidebar, tabs, an editor and a
 * terminal pane, status bar. Every colour is a live Studio token (styles in settings.css), so it shows the chosen
 * palette, accent and mode. Decorative: one image label for assistive tech.
 */
const SIDEBAR = ["Main computer", "matrix-os", "notes", "site", "Terminals"];
const EDITOR = ["import { studio } from \"matrix\";", "", "export function hello() {", "  return studio.open(\"chat\");", "}", "// your theme, everywhere"];
const TERMINAL = ["$ bun run test", "✓ 128 passed", "$ git status", "clean"];

export function StudioMiniPreview() {
  return (
    <div className="mx-mini-studio" role="img" aria-label="Studio preview">
      <div className="mx-mini-studio__rail">{[0, 1, 2, 3, 4].map((dot) => <span key={dot} />)}</div>
      <div className="mx-mini-studio__sidebar" aria-hidden>
        <span className="mx-mini-studio__search">Search</span>
        {SIDEBAR.map((name, row) => <span key={name} className="mx-mini-studio__row" data-active={row === 1 ? "" : undefined}>{name}</span>)}
      </div>
      <div className="mx-mini-studio__main" aria-hidden>
        <div className="mx-mini-studio__tabs">{["hello.ts", "Chat", "Terminal"].map((tab, index) => <span key={tab} data-active={index === 0 ? "" : undefined}>{tab}</span>)}</div>
        <div className="mx-mini-studio__panes">
          <div className="mx-mini-studio__editor">{EDITOR.map((line, index) => <span key={index}>{line || " "}</span>)}</div>
          <div className="mx-mini-studio__terminal">{TERMINAL.map((line, index) => <span key={index}>{line}</span>)}<i /></div>
        </div>
        <div className="mx-mini-studio__statusbar"><span>Main computer</span><span>2 working</span></div>
      </div>
    </div>
  );
}
