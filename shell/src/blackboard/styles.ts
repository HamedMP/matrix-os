/**
 * Host styles for the blackboard board, composer and system bar, ported from
 * the design sheets (`SysComposer`, `Main`, `Forming`, `Change`). Every colour
 * is a theme token (`packages/brand/src/themes/blackboard`), so the owner's
 * theme restyles the host chrome without a view being able to replace it.
 */
export const BLACKBOARD_STYLE_ID = "matrix-blackboard-host";

export const BLACKBOARD_CSS = `
.bb-board{position:absolute;inset:0;overflow-y:auto;box-sizing:border-box;background-color:var(--bg);background-image:radial-gradient(var(--ln) 1px,transparent 1px);background-size:28px 28px;color:var(--tx);font-family:var(--font);-webkit-font-smoothing:antialiased}
.bb-board[data-empty]{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:88px 16px}
.bb-view{width:100%;max-width:1240px;margin:0 auto;box-sizing:border-box;padding:88px 24px 200px}

.bb-dock{position:fixed;z-index:10;left:50%;bottom:max(24px,calc(env(safe-area-inset-bottom) + 12px));transform:translateX(-50%);width:min(640px,calc(100% - 32px));display:flex;flex-direction:column;align-items:center;gap:14px}
.bb-scrim{position:fixed;z-index:9;left:0;right:0;bottom:0;height:168px;pointer-events:none;background:linear-gradient(to bottom,transparent,color-mix(in srgb,var(--bg) 88%,transparent) 62%)}
.bb-board[data-empty] .bb-scrim{display:none}
.bb-board[data-empty] .bb-dock{position:static;transform:none;width:min(640px,100%);gap:22px}

.bb-pill{display:flex;align-items:center;gap:8px;width:100%;height:64px;box-sizing:border-box;padding:0 10px;border-radius:var(--r4);background:var(--glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid var(--ln2);box-shadow:var(--float);transition:border-color var(--motion) ease}
.bb-pill:focus-within,.bb-pill[data-busy]{border-color:color-mix(in srgb,var(--ac) 45%,var(--ln2))}
.bb-orbslot{position:relative;width:44px;height:44px;flex:none;display:grid;place-items:center}
.bb-orb{width:28px;height:28px;border-radius:50%;background:radial-gradient(circle at 35% 30%,var(--orbhi),var(--orb) 55%,var(--orblo));animation:bb-breathe 4s ease-in-out infinite}
.bb-pill[data-busy] .bb-orb{animation:none;box-shadow:0 0 18px color-mix(in srgb,var(--orb) 45%,transparent)}
.bb-ring{position:absolute;inset:3px;border-radius:50%;border:2px solid transparent;border-top-color:var(--ac);border-right-color:var(--ac);animation:bb-spin 1.1s linear infinite}
.bb-input{flex:1;min-width:0;height:44px;padding:0 4px;background:transparent;border:0;outline:none;color:var(--tx);font:inherit;font-size:17px;font-weight:300}
.bb-input::placeholder{color:var(--mu);opacity:1}
.bb-working{flex:1;min-width:0;margin:0;padding:0 4px;font-size:15px;font-weight:300;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bb-send{width:44px;height:44px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:22px;background:var(--tx);color:var(--bg);cursor:pointer;transition:opacity var(--motion) ease,transform var(--motion) ease}
.bb-send:not(:disabled):active{transform:scale(.94)}
.bb-send:disabled{opacity:.35;cursor:default}
.bb-send[data-busy]{background:transparent;color:var(--mu);border:1px solid var(--ln2);opacity:1}

.bb-suggestions{display:flex;flex-wrap:wrap;justify-content:center;gap:4px}
.bb-suggestion{min-height:44px;padding:0 14px;border:0;border-radius:22px;background:transparent;color:var(--mu);font:inherit;font-size:14px;font-weight:300;cursor:pointer;transition:color var(--motion) ease,background-color var(--motion) ease}
.bb-suggestion:hover:not(:disabled){color:var(--tx);background:var(--s2)}
.bb-suggestion:disabled{opacity:.5;cursor:default}

.bb-toast{display:flex;align-items:center;gap:10px;max-width:100%;min-height:44px;box-sizing:border-box;margin:0;padding:10px 18px 10px 14px;border-radius:22px;background:var(--s2);border:1px solid var(--ln2);font-size:14px;line-height:20px;color:var(--tx);animation:bb-rise var(--motion) ease-out}
.bb-toast[data-tone="error"]{border-color:color-mix(in srgb,var(--er) 40%,var(--ln2))}
.bb-toast-icon{flex:none;display:inline-flex}
.bb-toast[data-tone="done"] .bb-toast-icon{color:var(--ok)}
.bb-toast[data-tone="error"] .bb-toast-icon{color:var(--er)}

.bb-system{position:fixed;z-index:20;top:max(16px,env(safe-area-inset-top));left:16px;display:flex;align-items:center;gap:2px;padding:4px;border-radius:26px;background:var(--glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border:1px solid var(--ln);box-shadow:var(--float)}
.bb-system-button{width:44px;height:44px;display:grid;place-items:center;padding:0;border:0;border-radius:22px;background:transparent;color:var(--mu);cursor:pointer;transition:color var(--motion) ease,background-color var(--motion) ease}
.bb-system-button:hover{color:var(--tx);background:var(--s3)}
.bb-system-divider{width:1px;height:20px;margin:0 4px;background:var(--ln2)}

.bb-board :is(button,a):focus-visible,.bb-system-button:focus-visible{outline:2px solid var(--ac);outline-offset:2px}

@keyframes bb-breathe{0%,100%{transform:scale(1);box-shadow:0 0 16px color-mix(in srgb,var(--orb) 45%,transparent)}50%{transform:scale(1.08);box-shadow:0 0 28px color-mix(in srgb,var(--orb) 70%,transparent)}}
@keyframes bb-spin{to{transform:rotate(360deg)}}
@keyframes bb-rise{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}

@media (max-width:640px){
  .bb-view{padding:80px 16px 184px}
  .bb-dock{width:calc(100% - 24px);bottom:max(12px,calc(env(safe-area-inset-bottom) + 8px))}
  .bb-system{top:max(12px,env(safe-area-inset-top));left:12px}
}
@media (prefers-reduced-motion:reduce){
  .bb-orb,.bb-ring,.bb-toast{animation:none}
  .bb-pill,.bb-send,.bb-suggestion,.bb-system-button{transition:none}
}
`;
