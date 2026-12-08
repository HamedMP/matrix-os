import { desktopFonts, desktopPalette, palette } from '@matrix-os/brand/tokens';
import { rabbitMarkSvg } from '@matrix-os/brand/marks';

function attr(value: string) { return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); }

/**
 * Spec 2795 R-W7, Figma 41.3 (approval page 3140:87519, card 3140:87517). Rendering never decides:
 * chat apps fetch link previews, so the page only reads the link after a Clerk sign-in as the owner and
 * decides with an explicit POST. Plain text only (textContent), no third-party content in the page.
 * Hitstop: a 70 ms settle and one accent pulse on Approve, skipped under reduced motion.
 */
export function approvalPage(publishableKey: string, nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Approve · Matrix</title>
  <style>
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:${desktopPalette.paper};color:${desktopPalette.forest};font-family:${desktopFonts.display}}
  main{width:100%;max-width:440px;padding:28px;border:1px solid ${palette.border};border-radius:24px;background:${desktopPalette.paper}}.mark{width:40px;height:40px}
  h1{font-size:22px;line-height:1.25;margin:18px 0 6px}p{line-height:1.5;color:${desktopPalette.textMuted};margin:6px 0}.risk{display:inline-block;font-size:12px;padding:2px 8px;border-radius:8px;border:1px solid ${palette.border}}
  .actions{display:flex;gap:10px;margin-top:18px}button{font:inherit;flex:1;border-radius:12px;padding:14px;border:1px solid ${palette.border};background:transparent;color:inherit;cursor:pointer}
  button.primary{background:${desktopPalette.forest};color:${desktopPalette.paper};border-color:${desktopPalette.forest}}button:disabled{opacity:.6;cursor:default}
  .pulse{animation:pulse 420ms ease-out 70ms 1}@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(46,125,50,.45)}100%{box-shadow:0 0 0 14px rgba(46,125,50,0)}}
  @media (prefers-reduced-motion: reduce){.pulse{animation:none}}
  </style></head><body><main id="card"><div class="mark">${rabbitMarkSvg('mark')}</div>
  <h1 id="title">Loading…</h1><p id="meta"></p><p><span id="risk" class="risk" hidden></span></p>
  <div id="auth"></div>
  <div class="actions" id="actions" hidden><button id="decline" type="button">Decline</button><button id="approve" type="button" class="primary">Approve</button></div>
  <p id="status" role="status" aria-live="polite"></p></main>
  <script nonce="${nonce}">
  const el=id=>document.getElementById(id);const parts=location.pathname.split('/');const token=parts[parts.length-1];const valid=/^[A-Za-z0-9_-]{43}$/.test(token);let busy=false;
  const channelName={whatsapp:'WhatsApp',telegram:'Telegram'};
  const decidedText={approve:'Approved',decline:'Declined',cancelled:'This request was cancelled.',expired:'This request expired.'};
  function status(text){el('status').textContent=text}
  async function request(method,payload){const bearer=await window.Clerk.session.getToken();if(!bearer)throw new Error('auth');
    const path='/api/messaging/approvals/'+token+(method==='POST'?'/decision':'');
    const r=await fetch(path,{method,credentials:'omit',cache:'no-store',headers:{Authorization:'Bearer '+bearer,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{}),signal:AbortSignal.timeout(15000)});
    let body={};try{body=await r.json()}catch(error){console.warn('approval response unreadable',error&&error.name)}return {status:r.status,body}}
  function render(view){el('title').textContent=view.title;
    const at=new Date(view.requestedAt);el('meta').textContent='Requested from '+(channelName[view.channel]||'chat')+' at '+at.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
    el('risk').hidden=false;el('risk').textContent=view.risk==='high'?'High risk':view.risk==='medium'?'Medium risk':'Low risk';
    if(view.state==='decided'){el('actions').hidden=true;status(decidedText[view.decision]||'Already resolved.')}
    else if(view.state==='expired'){el('actions').hidden=true;status('This link expired. Open Matrix to see the request.')}
    else{el('actions').hidden=false;status('Only you can decide. This link works once.')}}
  async function decide(decision){if(busy)return;busy=true;el('approve').disabled=true;el('decline').disabled=true;status('Sending…');
    try{const r=await request('POST',{decision});
      if(r.status===200){el('actions').hidden=true;if(r.body.decided==='applied'&&r.body.decision==='approve'){await new Promise(res=>setTimeout(res,70));el('card').classList.add('pulse')}
        status(decidedText[r.body.decision]||'Already resolved.');return}
      if(r.status===409&&r.body.view){render(r.body.view);return}
      status(r.status===503?"Couldn't reach your computer. Try again.":'This link is not available.')}
    catch(error){status("Couldn't reach your computer. Try again.")}
    finally{busy=false;el('approve').disabled=false;el('decline').disabled=false}}
  el('approve').onclick=()=>decide('approve');el('decline').onclick=()=>decide('decline');
  async function ready(){if(!valid){el('title').textContent='This link is not valid.';return}
    try{await window.Clerk.load();
      if(!window.Clerk.session){el('title').textContent='Sign in to decide';window.Clerk.mountSignIn(el('auth'),{forceRedirectUrl:location.href});return}
      const r=await request('GET');if(r.status!==200){el('title').textContent='This link is not available.';status('Open Matrix to see your requests.');return}
      render(r.body)}catch(error){el('title').textContent='Matrix is unavailable right now.';status('Try again in a moment.')}}
  window.addEventListener('load',ready);
  </script><script nonce="${nonce}" async crossorigin="anonymous" data-clerk-publishable-key="${attr(publishableKey)}" src="https://clerk.matrix-os.com/npm/@clerk/clerk-js@5/dist/clerk.browser.js"></script></body></html>`;
}
