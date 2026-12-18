/**
 * Host styles for the blackboard: the board, the composer in every state, the
 * system button, questions and trust prompts, ported from the design sheets
 * (`SysComposer`, `SysWork`, `Main`, `Forming`, `Change`). Every colour is a
 * theme token (`packages/brand/src/themes/blackboard`), so the owner's theme
 * restyles the host without a view being able to replace it. Layering is set
 * inline from `SHELL_Z_INDEX` by `HostLayer`.
 */
export const BLACKBOARD_STYLE_ID = "matrix-blackboard-host";

const BOARD = `
.bb-root{position:absolute;inset:0;overflow:hidden;background-color:var(--bg);background-image:radial-gradient(var(--ln) 1px,transparent 1px);background-size:28px 28px;color:var(--tx);font-family:var(--font);-webkit-font-smoothing:antialiased}
.bb-views{position:absolute;inset:0;overflow-y:auto}
.bb-view{width:100%;max-width:1240px;margin:0 auto;box-sizing:border-box;padding:88px 24px 200px}
.bb-host{position:absolute;inset:0;pointer-events:none}
.bb-host :is(button,input,[role=menu],[role=alertdialog],[role=group],[role=status],[role=alert]){pointer-events:auto}
.bb-scrim{position:absolute;left:0;right:0;bottom:0;height:168px;background:linear-gradient(to bottom,transparent,color-mix(in srgb,var(--bg) 88%,transparent) 62%)}
`;

const DOCK = `
.bb-dock{position:absolute;left:50%;bottom:max(24px,calc(env(safe-area-inset-bottom) + 12px));transform:translateX(-50%);width:min(640px,calc(100% - 32px));display:flex;flex-direction:column;align-items:center;gap:14px}
.bb-dock[data-placement="center"]{top:50%;bottom:auto;transform:translate(-50%,-50%);gap:22px}
.bb-dock[data-anchor="bottom-left"]{left:24px;transform:none}
.bb-dock[data-anchor="bottom-right"]{left:auto;right:24px;transform:none}
.bb-dock[data-anchor="top-center"]{top:max(24px,env(safe-area-inset-top));bottom:auto}
.bb-dock[data-anchor="center"]{top:50%;bottom:auto;transform:translate(-50%,-50%)}
.bb-dock[data-anchor="left"],.bb-dock[data-anchor="right"]{top:50%;bottom:auto;width:min(420px,calc(100% - 32px));transform:translateY(-50%)}
.bb-dock[data-anchor="left"]{left:24px}
.bb-dock[data-anchor="right"]{left:auto;right:24px}
.bb-dock[data-orb="ivory"]{--orbhi:var(--tx);--orb:color-mix(in srgb,var(--tx) 82%,var(--mu));--orblo:var(--mu)}
.bb-dock[data-orb="accent"]{--orbhi:color-mix(in srgb,var(--ac) 55%,var(--tx));--orb:var(--ac);--orblo:color-mix(in srgb,var(--ac) 70%,var(--bg))}
`;

const PILL = `
.bb-pill{display:flex;align-items:center;gap:8px;width:100%;height:64px;box-sizing:border-box;padding:0 10px;border-radius:var(--r4);background:var(--glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid var(--ln2);box-shadow:var(--float);transition:border-color var(--motion) ease}
.bb-pill[data-shape="round"]{border-radius:var(--r3)}
.bb-pill[data-shape="square"]{border-radius:var(--r2)}
.bb-pill[data-size="sm"]{height:52px}
.bb-pill[data-size="lg"]{height:72px}
.bb-pill:focus-within,.bb-pill[data-busy],.bb-pill[data-context]{border-color:color-mix(in srgb,var(--ac) 45%,var(--ln2))}
.bb-orbslot{pointer-events:auto;touch-action:none;position:relative;width:44px;height:44px;flex:none;display:grid;place-items:center;padding:0;border:0;background:transparent;border-radius:22px}
.bb-orb{width:28px;height:28px;border-radius:50%;background:radial-gradient(circle at 35% 30%,var(--orbhi),var(--orb) 55%,var(--orblo));animation:bb-breathe 4s ease-in-out infinite}
.bb-pill[data-busy] .bb-orb{animation:none;box-shadow:0 0 18px color-mix(in srgb,var(--orb) 45%,transparent)}
.bb-ring{position:absolute;inset:3px;border-radius:50%;border:2px solid transparent;border-top-color:var(--ac);border-right-color:var(--ac);animation:bb-spin 1.1s linear infinite}
.bb-input{flex:1;min-width:0;height:44px;padding:0 4px;background:transparent;border:0;outline:none;color:var(--tx);font:inherit;font-size:17px;font-weight:300}
.bb-input::placeholder{color:var(--mu);opacity:1}
.bb-working{flex:1;min-width:0;margin:0;padding:0 4px;font-size:15px;font-weight:300;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:10px}
.bb-wave{display:inline-flex;align-items:center;gap:3px;height:24px}
.bb-wave i{display:block;width:3px;height:100%;border-radius:2px;background:var(--orb);animation:bb-wave 1s ease-in-out infinite}
.bb-wave i:nth-child(2n){animation-delay:-.3s;height:60%}
.bb-wave i:nth-child(3n){animation-delay:-.6s;height:40%}
.bb-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;max-width:40%;box-sizing:border-box;padding:0 6px 0 12px;border-radius:16px;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bb-chip[data-kind="context"]{background:var(--acs);color:var(--act)}
.bb-chip[data-kind="file"]{padding:0 12px;background:var(--s2);border:1px solid var(--ln);color:var(--mu);font-size:13px}
.bb-chip-clear{width:24px;height:24px;display:grid;place-items:center;padding:0;border:0;border-radius:12px;background:transparent;color:inherit;cursor:pointer}
.bb-icon-button{width:44px;height:44px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:22px;background:transparent;color:var(--mu);cursor:pointer}
.bb-icon-button:hover{color:var(--tx);background:var(--s3)}
.bb-model{flex:none;display:inline-flex;align-items:center;gap:4px;height:36px;padding:0 10px 0 12px;border:0;border-radius:18px;background:var(--s3);color:var(--mu);font:inherit;font-size:13px;cursor:pointer}
.bb-send{width:44px;height:44px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:22px;background:var(--tx);color:var(--bg);cursor:pointer;transition:opacity var(--motion) ease,transform var(--motion) ease}
.bb-send:not(:disabled):active{transform:scale(.94)}
.bb-send:disabled{opacity:.35;cursor:default}
.bb-send[data-stop]{background:transparent;color:var(--tx);border:1px solid var(--ln2)}
.bb-collapsed{display:inline-flex;align-items:center;gap:10px;height:52px;padding:0 20px 0 8px;border-radius:26px;background:var(--glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid var(--ln2);box-shadow:var(--float);color:var(--mu);font:inherit;font-size:15px;font-weight:300;cursor:pointer}
`;

const AROUND = `
.bb-steps{display:flex;gap:18px;margin:0;padding:0;list-style:none;font-size:13px;color:var(--mu)}
.bb-steps [aria-current="step"]{color:var(--tx)}
.bb-steps [data-past]{color:var(--tx);opacity:.8}
.bb-toast{display:flex;align-items:center;gap:10px;max-width:100%;min-height:44px;box-sizing:border-box;margin:0;padding:6px 8px 6px 14px;border-radius:22px;background:var(--s2);border:1px solid var(--ln2);font-size:14px;line-height:20px;color:var(--tx);animation:bb-rise var(--motion) ease-out}
.bb-toast[data-tone="error"]{padding-right:18px;border-color:color-mix(in srgb,var(--er) 40%,var(--ln2))}
.bb-toast[data-tone="needs-you"]{border-color:color-mix(in srgb,var(--ac) 40%,var(--ln2))}
.bb-toast-icon{flex:none;display:inline-flex}
.bb-toast [role="status"],.bb-toast[role="alert"]{max-height:30vh;overflow-y:auto;overflow-wrap:anywhere;white-space:pre-line}
.bb-toast[data-tone="done"] .bb-toast-icon{color:var(--ok)}
.bb-toast[data-tone="error"] .bb-toast-icon{color:var(--er)}
.bb-toast-action{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 12px;border:0;border-radius:16px;background:transparent;color:var(--mu);font:inherit;font-size:14px;cursor:pointer}
.bb-toast-action[data-primary]{background:var(--s3);color:var(--tx)}
.bb-ask{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;font-size:15px;color:var(--tx)}
.bb-ask p{margin:0 6px 0 0}
.bb-answer{min-height:44px;padding:0 16px;border-radius:22px;border:1px solid var(--ln2);background:var(--s1);color:var(--tx);font:inherit;font-size:14px;cursor:pointer}
.bb-answer:first-of-type{background:var(--tx);color:var(--bg);border-color:var(--tx)}
.bb-suggestions{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;margin:0;padding:0;list-style:none}
.bb-suggestion{min-height:44px;padding:0 14px;border:0;border-radius:22px;background:transparent;color:var(--mu);font:inherit;font-size:14px;font-weight:300;cursor:pointer;transition:color var(--motion) ease,background-color var(--motion) ease}
.bb-suggestion:hover:not(:disabled),.bb-suggestion[aria-expanded="true"]{color:var(--tx);background:var(--s2)}
.bb-suggestion:disabled{opacity:.5;cursor:default}
`;

const SYSTEM = `
.bb-system{position:absolute;top:max(16px,env(safe-area-inset-top));left:16px;width:48px;height:48px;display:grid;place-items:center;padding:0;border-radius:24px;background:var(--glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid var(--ln);box-shadow:var(--float);color:var(--mu);cursor:pointer}
.bb-system:hover,.bb-system[data-state="open"]{color:var(--tx)}
.bb-menu{min-width:220px;padding:6px;border-radius:var(--r3);background:var(--s1);border:1px solid var(--ln2);box-shadow:var(--float);color:var(--tx);font-family:var(--font)}
.bb-menu [role^="menuitem"]{min-height:40px;border-radius:var(--r2);font-size:14px;color:var(--tx)}
.bb-menu [role^="menuitem"][data-highlighted]{background:var(--s3);color:var(--tx)}
.bb-menu [role="separator"]{background:var(--ln)}
.bb-menu-hint{margin-left:auto;padding-left:16px;color:var(--mu);font-size:12px}
.bb-menu-status{padding:6px 8px;color:var(--mu);font-size:12px}
.bb-menu-status[data-offer]{color:var(--tx);font-weight:500}
.bb-safe{position:absolute;top:max(16px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;max-width:calc(100% - 160px);min-height:44px;box-sizing:border-box;padding:6px 8px 6px 14px;border-radius:22px;background:var(--s2);border:1px solid var(--ac);color:var(--tx);font-size:14px}
.bb-versions{pointer-events:auto;position:absolute;top:76px;left:16px;bottom:auto;right:auto;margin:0;width:min(380px,calc(100% - 32px));max-height:calc(100% - 200px);overflow-y:auto;box-sizing:border-box;padding:14px;border-radius:var(--r3);background:var(--s1);border:1px solid var(--ln2);box-shadow:var(--float);color:var(--tx)}
.bb-versions-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
.bb-versions-head h2{margin:0;font-size:16px;font-weight:400}
.bb-versions-note{margin:6px 0;font-size:14px;color:var(--mu)}
.bb-versions-note[data-tone="error"]{color:var(--tx)}
.bb-convo{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:14px}
.bb-convo-turn{display:flex;flex-direction:column;gap:6px}
.bb-convo-owner{align-self:flex-end;max-width:85%;margin:0;padding:8px 12px;border-radius:14px;background:var(--s3);font-size:14px;line-height:20px;white-space:pre-line;overflow-wrap:anywhere}
.bb-convo-matrix{align-self:flex-start;max-width:95%;margin:0;font-size:14px;line-height:20px;color:var(--tx);white-space:pre-line;overflow-wrap:anywhere}
.bb-convo-matrix[data-tone="error"]{color:var(--mu)}
.bb-convo-turn .bb-version-meta{align-self:flex-start}
.bb-versions-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
.bb-version{display:flex;align-items:center;gap:10px;min-height:52px;padding:4px 6px;border-radius:var(--r2)}
.bb-version-text{flex:1;min-width:0;display:flex;flex-direction:column;font-size:14px}
.bb-version-meta{color:var(--mu);font-size:12px;white-space:nowrap}
`;

const SELECT = `
.bb-node{min-width:0;border-radius:var(--r2)}
.bb-node[data-selected]{outline:2px solid var(--ac);outline-offset:4px}
.bb-node-anchor{position:fixed;width:0;height:0;pointer-events:none}
`;

const TRUST = `
.bb-trust-layer{position:absolute;inset:0;display:grid;place-items:center;padding:24px;background:color-mix(in srgb,var(--bg) 55%,transparent)}
.bb-trust{position:static;inset:auto;margin:0;width:min(640px,100%);max-width:none;box-sizing:border-box;padding:20px;border-radius:var(--r4);background:var(--s1);border:1px solid var(--ac);box-shadow:var(--float);color:var(--tx)}
.bb-trust-head{display:flex;align-items:center;gap:10px;margin:0 0 14px;font-size:16px;font-weight:400}
.bb-trust-badge{margin-left:auto;padding:2px 10px;border-radius:12px;background:var(--acs);color:var(--act);font-size:13px}
.bb-trust-detail{margin:-8px 0 14px;color:var(--mu);font-size:14px}
.bb-trust-code{margin:0 0 16px;padding:12px 14px;border-radius:var(--r2);background:var(--s2);font-family:"Geist Mono",ui-monospace,monospace;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.bb-trust-options{display:flex;flex-direction:column;gap:8px;margin:0 0 16px}
.bb-trust-option{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 14px;border-radius:var(--r2);border:1px solid var(--ln2);cursor:pointer;font-size:15px}
.bb-trust-option:has(input:checked){border-color:var(--tx)}
.bb-trust-option input{position:absolute;opacity:0;pointer-events:none}
.bb-trust-letter{color:var(--mu);font-family:"Geist Mono",ui-monospace,monospace;font-size:13px}
.bb-trust-source{margin-left:auto;color:var(--mu);font-family:"Geist Mono",ui-monospace,monospace;font-size:13px}
.bb-trust-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.bb-trust-button{min-height:44px;padding:0 18px;border-radius:var(--r2);border:1px solid var(--ln2);background:transparent;color:var(--tx);font:inherit;font-size:15px;cursor:pointer}
.bb-trust-button[data-primary]{background:var(--tx);border-color:var(--tx);color:var(--bg)}
.bb-trust-button[data-quiet]{border-color:transparent;color:var(--mu)}
.bb-trust-where{margin-left:auto;color:var(--mu);font-family:"Geist Mono",ui-monospace,monospace;font-size:13px}
`;

const MOTION = `
.bb-root :is(button,a,input):focus-visible,.bb-host :is(button,input):focus-visible{outline:2px solid var(--ac);outline-offset:2px}
:is(.bb-root,.bb-host) .bb-input:focus-visible{outline:none}
@keyframes bb-breathe{0%,100%{transform:scale(1);box-shadow:0 0 16px color-mix(in srgb,var(--orb) 45%,transparent)}50%{transform:scale(1.08);box-shadow:0 0 28px color-mix(in srgb,var(--orb) 70%,transparent)}}
@keyframes bb-spin{to{transform:rotate(360deg)}}
@keyframes bb-wave{0%,100%{transform:scaleY(.4)}50%{transform:scaleY(1)}}
@keyframes bb-rise{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (max-width:640px){
  .bb-view{padding:80px 16px 184px}
  .bb-dock{width:calc(100% - 24px);bottom:max(12px,calc(env(safe-area-inset-bottom) + 8px))}
  .bb-system{top:max(12px,env(safe-area-inset-top));left:12px}
}
@media (prefers-reduced-motion:reduce){
  .bb-orb,.bb-ring,.bb-toast,.bb-wave i{animation:none}
  .bb-pill,.bb-send,.bb-suggestion{transition:none}
}
`;

export const BLACKBOARD_CSS = [BOARD, DOCK, PILL, AROUND, SYSTEM, SELECT, TRUST, MOTION].join("");
