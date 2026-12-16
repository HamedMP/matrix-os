/** Host-drawn Settings (spec 2797 → Protected core). Theme tokens only. */
export const SETTINGS_STYLE_ID = "bb-settings";

export const SETTINGS_CSS = `
.bb-settings-nav{pointer-events:auto;position:absolute;top:76px;left:16px;width:240px;box-sizing:border-box;padding:10px;border-radius:var(--r3);background:var(--s1);border:1px solid var(--ln2);box-shadow:var(--float);color:var(--tx);font-family:var(--font)}
.bb-settings-nav h2{margin:4px 8px 8px;font-size:12px;font-weight:400;color:var(--mu)}
.bb-settings-nav ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
.bb-settings-link{display:flex;align-items:center;width:100%;min-height:44px;box-sizing:border-box;padding:0 10px;border:0;border-radius:var(--r2);background:transparent;color:var(--tx);font:inherit;font-size:14px;text-align:start;cursor:pointer}
.bb-settings-link:hover,.bb-settings-link[aria-pressed="true"]{background:var(--s3)}
.bb-settings-link[data-quiet]{color:var(--mu);margin-top:6px;border-top:1px solid var(--ln);border-radius:0 0 var(--r2) var(--r2)}
.bb-settings-sheet{pointer-events:auto;position:absolute;margin:0;padding:0;width:auto;height:auto;top:76px;left:272px;right:16px;bottom:16px;max-width:820px;overflow-y:auto;box-sizing:border-box;border-radius:var(--r3);background:var(--s1);border:1px solid var(--ln2);box-shadow:var(--float);color:var(--tx)}
.bb-settings-sheet-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:4px 8px 4px 18px;background:var(--s1);border-bottom:1px solid var(--ln)}
.bb-settings-sheet-head h2{margin:0;font-size:16px;font-weight:400}
.bb-settings-recovery{display:flex;flex-direction:column;gap:12px;padding:18px;font-size:14px}
.bb-settings-recovery p{margin:0;color:var(--mu)}
.bb-settings-view .bb-view{padding-left:280px}
@media (max-width:900px){
  .bb-settings-nav{left:12px;right:12px;width:auto}
  .bb-settings-nav ul{flex-direction:row;overflow-x:auto}
  .bb-settings-link{white-space:nowrap}
  .bb-settings-sheet{top:180px;left:12px;right:12px;bottom:12px}
  .bb-settings-view .bb-view{padding-left:16px;padding-top:200px}
}
`;
