import { desktopFonts, desktopPalette } from '@matrix-os/brand/tokens';
import { rabbitMarkSvg } from '@matrix-os/brand/marks';
import { CLERK_SCRIPT_ORIGIN, escapeHtmlAttr } from './auth-pages.js';

/** The pages for an app's month-long sign-in (spec 2803): say yes to it, and see or end it later. */
export const CONNECTED_APPS_PATH = '/auth/device/apps';

const FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,200..800&amp;display=swap" rel="stylesheet">`;

const STYLE = `
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:${desktopPalette.canvas};color:${desktopPalette.forest};font-family:${desktopFonts.display};font-optical-sizing:auto;line-height:1.5;-webkit-font-smoothing:antialiased}
main{width:min(520px,100%);padding:clamp(24px,6vw,48px);border:1px solid rgba(14,52,34,.16);border-radius:28px;background:${desktopPalette.paper};box-shadow:0 30px 90px rgba(14,52,34,.12)}
.rabbit-mark{display:block;height:44px;width:auto;margin-bottom:24px;fill:currentColor}
h1{margin:0 0 8px;font-size:clamp(28px,6vw,36px);font-weight:700;letter-spacing:-.03em;line-height:1.1;text-wrap:balance}
p{margin:0 0 16px;color:${desktopPalette.textMuted};text-wrap:pretty}
ul{margin:0 0 20px;padding-left:20px}li{margin:4px 0}
.code{display:block;margin:0 0 20px;padding:16px;border-radius:14px;background:${desktopPalette.surfaceMuted};color:${desktopPalette.forest};font-family:${desktopFonts.mono};font-size:clamp(26px,7vw,34px);font-weight:600;letter-spacing:.08em;text-align:center}
.who{overflow-wrap:anywhere;color:${desktopPalette.forest}}
.apps{margin:0;padding:0;list-style:none}
.apps li{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0;padding:16px 0;border-top:1px solid rgba(14,52,34,.14)}
@media (max-width:480px){.apps li{flex-direction:column;align-items:stretch;gap:12px}}
.apps strong{display:block}.apps span{display:block;color:${desktopPalette.textMuted};font-size:14px}
button{min-height:44px;padding:0 20px;border:0;border-radius:14px;background:${desktopPalette.forest};color:${desktopPalette.paper};font:inherit;font-weight:700;cursor:pointer}
button:hover{background:${desktopPalette.forestHover}}button:disabled{opacity:.55;cursor:default}
button:focus-visible,a:focus-visible{outline:3px solid ${desktopPalette.gold};outline-offset:3px}
#allow{width:100%}.end{flex:none;background:transparent;color:${desktopPalette.danger};box-shadow:inset 0 0 0 1px rgba(159,63,44,.4)}.end:hover{background:rgba(159,63,44,.08)}
a{color:inherit}.small{margin:16px 0 0;font-size:14px}#status{min-height:24px;margin:12px 0 0;color:${desktopPalette.danger}}#status:empty{min-height:0;margin:0}`;

function page(title: string, body: string, clerk?: { publishableKey: string | null; nonce: string; script: string }): string {
  const scripts = clerk?.publishableKey ? `
<script nonce="${clerk.nonce}">${CLERK_HELPERS}${clerk.script}</script>
<script id="clerk-script" nonce="${clerk.nonce}" async crossorigin="anonymous" data-clerk-publishable-key="${escapeHtmlAttr(clerk.publishableKey)}" src="${CLERK_SCRIPT_ORIGIN}/npm/@clerk/clerk-js@5/dist/clerk.browser.js"></script>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
${FONT_LINKS}
<style>${STYLE}</style></head>
<body><main>${rabbitMarkSvg('rabbit-mark')}${body}</main>${scripts}</body></html>`;
}

/** Runs in the page, before Clerk has loaded. `signedIn` is the page's own function. */
const CLERK_HELPERS = `
const el = (id) => document.getElementById(id);
const say = (text) => { el('status').textContent = text; };
async function api(path, options) {
  const token = window.Clerk && window.Clerk.session ? await window.Clerk.session.getToken() : null;
  if (!token) { showSignIn(); return null; }
  return fetch(path, { ...options, credentials: 'same-origin', signal: AbortSignal.timeout(10000),
    headers: { ...(options && options.headers), Authorization: 'Bearer ' + token } });
}
function showSignIn() {
  el('signed-in').hidden = true;
  const area = el('sign-in');
  area.hidden = false;
  if (area.dataset.mounted) return;
  area.dataset.mounted = 'true';
  window.Clerk.mountSignIn(area, { forceRedirectUrl: location.href, fallbackRedirectUrl: location.href, oauthFlow: 'redirect' });
}
async function start() {
  try {
    await window.Clerk.load();
    if (!window.Clerk.session) { showSignIn(); return; }
    el('sign-in').hidden = true;
    el('signed-in').hidden = false;
    await signedIn();
  } catch (error) {
    console.error('[matrix] sign-in page failed', error instanceof Error ? error.name : 'UnknownError');
    say('This page could not load. Refresh and try again.');
  }
}
document.addEventListener('DOMContentLoaded', () => {
  if (window.Clerk) { start(); return; }
  el('clerk-script').addEventListener('load', start);
  el('clerk-script').addEventListener('error', () => say('This page could not load. Refresh and try again.'));
});`;

const APPROVAL_SCRIPT = `
function signedIn() {
  const user = window.Clerk.user;
  const email = user && user.primaryEmailAddress ? user.primaryEmailAddress.emailAddress : '';
  el('who').textContent = (user && user.username ? '@' + user.username : email) || 'your account';
  el('allow').disabled = false;
}
el('approval').addEventListener('submit', async (event) => {
  event.preventDefault();
  say('');
  el('allow').disabled = true;
  try {
    const response = await api('/auth/device/approve', { method: 'POST', body: new URLSearchParams(new FormData(event.target)) });
    if (!response) return;
    if (response.ok) { const html = await response.text(); document.open(); document.write(html); document.close(); return; }
    say(response.status === 404 || response.status === 410
      ? 'This code has expired. Sign in again in Matrix Make to get a new one.'
      : 'That did not work. Refresh and try again.');
  } catch (error) {
    console.error('[matrix] approval failed', error instanceof Error ? error.name : 'UnknownError');
    say('That did not work. Refresh and try again.');
  }
  el('allow').disabled = false;
});`;

export function appApprovalPage(input: { userCode: string; csrf: string; publishableKey: string | null; scriptNonce: string }): string {
  const code = input.userCode.replace(/[^A-Z0-9-]/gi, '').toUpperCase();
  return page('Sign in to Matrix Make', `
<h1>Sign in to Matrix Make</h1>
<div id="sign-in"></div>
<form id="approval" method="POST" action="/auth/device/approve">
<div id="signed-in" hidden>
<p>Matrix Make shows a code. Go on only if it is this one.</p>
<span class="code">${code}</span>
<p>You are signed in as <strong id="who" class="who"></strong>. Matrix Make will be able to:</p>
<ul><li>see your computers, open them and run commands on them</li><li>read your chats, answer in them and stop an answer</li></ul>
<p>This lasts 30 days. You can end it at any time in Matrix Make or under <a href="${CONNECTED_APPS_PATH}" target="_blank" rel="noopener">Connected apps</a>.</p>
<input type="hidden" name="userCode" value="${code}"><input type="hidden" name="csrf" value="${input.csrf.replace(/[^a-f0-9]/gi, '')}">
<button id="allow" type="submit" disabled>Allow for 30 days</button>
<p class="small">If the code is different, or you did not start this, close this page.</p>
</div></form>
<p id="status" role="status" aria-live="polite">${input.publishableKey ? '' : 'Sign-in is unavailable. Refresh and try again.'}</p>`,
  { publishableKey: input.publishableKey, nonce: input.scriptNonce, script: APPROVAL_SCRIPT });
}

export function appApprovedPage(): string {
  return page('Signed in to Matrix Make', `
<h1>Matrix Make is signed in</h1>
<p>You can close this page and go back to Matrix Make.</p>
<p class="small">To end it later, sign out in Matrix Make or open <a href="${CONNECTED_APPS_PATH}">Connected apps</a>.</p>`);
}

const APPS_SCRIPT = `
const day = (time) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
function row(app) {
  const item = document.createElement('li');
  const text = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = app.clientId === 'matrix-make' ? 'Matrix Make' : app.clientId;
  const since = document.createElement('span');
  since.textContent = 'Signed in on ' + day(app.createdAt) + ', last used on ' + day(app.lastUsedAt);
  const until = document.createElement('span');
  until.textContent = 'Ends on ' + day(app.expiresAt);
  text.append(name, since, until);
  const end = document.createElement('button');
  end.type = 'button';
  end.className = 'end';
  end.textContent = 'End access';
  end.setAttribute('aria-label', 'End access for ' + name.textContent + ', signed in on ' + day(app.createdAt));
  end.addEventListener('click', async () => {
    say('');
    end.disabled = true;
    try {
      const response = await api('/api/auth/device/apps/' + encodeURIComponent(app.id), { method: 'DELETE' });
      if (!response) return;
      if (response.ok) { await signedIn(); return; }
    } catch (error) {
      console.error('[matrix] ending access failed', error instanceof Error ? error.name : 'UnknownError');
    }
    say('Access could not be ended. Try again.');
    end.disabled = false;
  });
  item.append(text, end);
  return item;
}
async function signedIn() {
  const response = await api('/api/auth/device/apps');
  if (!response) return;
  if (!response.ok) { say('Your apps could not be loaded. Refresh and try again.'); return; }
  const apps = (await response.json()).apps;
  el('apps').replaceChildren(...apps.map(row));
  el('none').hidden = apps.length > 0;
}`;

export function connectedAppsPage(publishableKey: string | null, nonce: string): string {
  return page('Connected apps | Matrix OS', `
<h1>Connected apps</h1>
<p>Apps that reach your Matrix computers and chats. Ending access signs the app out at once.</p>
<p>Access also ends when you change your password or sign out another device in your account. Signing out of Matrix OS does not end it.</p>
<div id="sign-in"></div>
<div id="signed-in" hidden><ul id="apps" class="apps"></ul><p id="none" hidden>No app is signed in.</p></div>
<p id="status" role="status" aria-live="polite">${publishableKey ? '' : 'Sign-in is unavailable. Refresh and try again.'}</p>`,
  { publishableKey, nonce, script: APPS_SCRIPT });
}
