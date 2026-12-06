import { appSessionSignOutScript } from './auth-session-sign-out-script.js';
import { freePlanAuthScript, freePlanSignUpStory, type AuthPageFreePlanOptions } from './auth-page-free-plan.js';
import type { UserMachineRecord } from './db.js';
import { normalizeDeviceReturnPath } from './request-routing.js';
import { getAuthPageIndexingTags } from './auth-page-indexing.js';
import { escapeHtmlAttr, escapeHtml, escapeInlineScriptJson } from './html-escaping.js';
export { escapeHtmlAttr, escapeHtml, escapeInlineScriptJson } from './html-escaping.js';

export const CLERK_SCRIPT_ORIGIN = 'https://clerk.matrix-os.com';
const BROWSER_CLERK_SIGN_OUT_TIMEOUT_MS = 10_000;

function deviceReturnTargetFromRedirectPath(redirectTarget: string): string {
  try {
    const url = new URL(redirectTarget, 'https://app.matrix-os.com');
    return normalizeDeviceReturnPath(url.searchParams.get('device_return')) ?? '';
  } catch (err: unknown) {
    console.warn('[platform] Failed to extract device return target:', err instanceof Error ? err.message : String(err));
    return '';
  }
}

export function buildBillingSetupTarget(appShellOrigin: string, redirectTarget: string): string {
  const url = new URL('/', appShellOrigin);
  url.searchParams.set('billing', 'setup');
  const deviceReturnTarget = deviceReturnTargetFromRedirectPath(redirectTarget);
  if (deviceReturnTarget) url.searchParams.set('device_return', deviceReturnTarget);
  return url.toString();
}

export function getAuthPage(
  publishableKey: string,
  mode: 'sign-in' | 'sign-up',
  scriptNonce: string,
  redirectTarget: string,
  appShellOrigin: string,
  freePlanOptions: AuthPageFreePlanOptions = {},
) {
  const freePlanStory = freePlanSignUpStory(mode, freePlanOptions);
  const escapedPublishableKey = escapeHtmlAttr(publishableKey);
  const redirectTargetJson = escapeInlineScriptJson(redirectTarget);
  const deviceReturnTargetJson = escapeInlineScriptJson(deviceReturnTargetFromRedirectPath(redirectTarget));
  const signOutTargetJson = escapeInlineScriptJson(mode === 'sign-up' ? '/sign-up' : '/sign-in');
  const billingSetupTargetJson = escapeInlineScriptJson(buildBillingSetupTarget(appShellOrigin, redirectTarget));
  const modeLabel = mode === 'sign-up' ? 'Create your free Matrix account' : 'Welcome back to Matrix';
  const modeDetail = freePlanStory
    ? freePlanStory.lead
    : mode === 'sign-up'
    ? 'Start with a free account. Choose your cloud computer to see available trial offers and billing details.'
    : 'Sign in to continue to your Matrix computer, provisioning status, or trial checkout.';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<script src="/billing/tracking.js"></script>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${getAuthPageIndexingTags(mode, appShellOrigin)}
  <link rel="icon" href="data:,">
  <title>Matrix OS</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      min-height: 100vh;
      background: #E2E2CF;
      color: #32352E;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .page {
      min-height: 100vh;
      display: grid;
      grid-template-columns: minmax(0, 1.05fr) minmax(420px, 0.95fr);
    }
    .story {
      position: relative;
      display: flex;
      align-items: center;
      overflow: hidden;
      border-right: 1px solid #D6D3C8;
      background: #E0E1CA;
      padding: 64px;
    }
    .story::before {
      content: "";
      position: absolute;
      inset: 0;
      background:
        radial-gradient(ellipse at 24% 20%, rgba(250,250,245,0.78) 0%, transparent 55%),
        radial-gradient(ellipse at 82% 72%, rgba(208,111,37,0.12) 0%, transparent 60%);
    }
    .story::after {
      content: "";
      position: absolute;
      inset: 0;
      opacity: 0.08;
      background-image:
        linear-gradient(rgba(67,78,63,0.28) 1px, transparent 1px),
        linear-gradient(90deg, rgba(67,78,63,0.28) 1px, transparent 1px);
      background-size: 42px 42px;
    }
    .story-inner { position: relative; z-index: 1; max-width: 560px; }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 48px;
      color: #434E3F;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.16em;
      text-transform: uppercase;
    }
    .logo {
      width: 34px;
      height: 34px;
      display: grid;
      place-items: center;
      border-radius: 12px;
      background: rgba(250,250,245,0.58);
      border: 1px solid rgba(67,78,63,0.14);
      color: #D06F25;
    }
    .eyebrow {
      margin-bottom: 18px;
      color: #7A7768;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.28em;
      text-transform: uppercase;
    }
    h1 {
      max-width: 560px;
      color: #434E3F;
      font-size: clamp(2.4rem, 6vw, 4.8rem);
      line-height: 0.98;
      letter-spacing: -0.04em;
      font-weight: 750;
      margin-bottom: 24px;
    }
    .lead {
      max-width: 500px;
      color: #5C5A4F;
      font-size: 16px;
      line-height: 1.8;
    }
    .proof {
      display: grid;
      gap: 12px;
      margin-top: 38px;
    }
    .proof-row {
      display: flex;
      gap: 12px;
      align-items: flex-start;
      color: #5C5A4F;
      font-size: 13px;
      line-height: 1.55;
    }
    .dot {
      width: 9px;
      height: 9px;
      margin-top: 5px;
      border-radius: 999px;
      background: #D06F25;
      box-shadow: 0 0 0 5px rgba(208,111,37,0.12);
      flex: none;
    }
    .auth-panel {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 48px;
    }
    .auth-card {
      width: 100%;
      max-width: 390px;
      min-height: 470px;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 1px solid #D6D3C8;
      border-radius: 24px;
      background: rgba(250,250,245,0.68);
      box-shadow: 0 24px 80px rgba(50,53,46,0.12);
      padding: 32px;
      backdrop-filter: blur(14px);
    }
    .auth-card.default-installs-card {
      width: min(1180px, 94vw);
      max-width: 1180px;
      height: min(760px, 90vh);
      min-height: 0;
      align-items: stretch;
      overflow: hidden;
      padding: 0;
    }
    body.default-installs-active { overflow: hidden; }
    body.default-installs-active .page { display: block; min-height: 100vh; }
    body.default-installs-active .story { display: none; }
    body.default-installs-active .auth-panel {
      min-height: 100vh;
      padding: 24px;
      background: rgba(50,53,46,0.20);
      backdrop-filter: blur(18px);
    }
    #auth { width: 100%; min-height: 400px; display: flex; align-items: center; justify-content: center; }
    .loading { color: #7A7768; font-size: 14px; }
    .session-state {
      display: grid;
      gap: 12px;
      width: 100%;
      color: #32352E;
      text-align: left;
    }
    .session-state h2 {
      margin: 0;
      color: #434E3F;
      font-size: 24px;
      line-height: 1.12;
    }
    .session-state p {
      margin: 0;
      color: #5C5A4F;
      font-size: 14px;
      line-height: 1.6;
    }
    .session-actions {
      display: grid;
      gap: 10px;
      margin-top: 4px;
    }
    .session-actions button {
      width: 100%;
      min-height: 44px;
      border: 1px solid #C9C4B8;
      border-radius: 14px;
      background: rgba(250,250,245,0.76);
      color: #32352E;
      cursor: pointer;
      font: inherit;
      font-size: 14px;
      font-weight: 650;
    }
    .session-actions button.primary {
      border-color: #D06F25;
      background: #D06F25;
      color: #fffdf6;
    }
    .default-installs-state {
      display: grid;
      gap: 12px;
      width: 100%;
      max-width: 100%;
      padding: 18px;
      overflow-y: auto;
    }
    .install-hero {
      padding: 0;
    }
    .install-kicker {
      margin: 0 0 8px;
      color: rgba(67,78,63,0.6);
      font-size: 11px;
      font-weight: 750;
      letter-spacing: 0.2em;
      text-transform: uppercase;
    }
    .install-title {
      margin: 0;
      color: #32352E;
      font-size: 18px;
      line-height: 1.08;
      font-weight: 750;
      letter-spacing: 0;
    }
    .install-detail {
      margin: 10px 0 0;
      max-width: 560px;
      color: rgba(67,78,63,0.7);
      font-size: 14px;
      line-height: 1.6;
    }
    .developer-tools-panel {
      border: 1px solid rgba(67,78,63,0.12);
      border-radius: 22px;
      background: rgba(255,255,255,0.86);
      padding: 14px;
    }
    .developer-tools-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 12px;
      padding: 0 4px;
    }
    .developer-tools-header h3 {
      margin: 0;
      color: #32352E;
      font-size: 14px;
      line-height: 1.25;
      font-weight: 700;
    }
    .developer-tools-header p {
      margin: 0;
      color: rgba(67,78,63,0.45);
      font-size: 12px;
      line-height: 1.5;
      text-align: right;
    }
    .developer-tool-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .developer-tool-option {
      min-height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border: 1px solid rgba(67,78,63,0.1);
      border-radius: 14px;
      background: #fff;
      color: #32352E;
      cursor: pointer;
      padding: 8px 12px;
      transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease;
    }
    .developer-tool-option.selected {
      border-color: #D06F25;
      background: #fff7ec;
      box-shadow: 0 10px 24px rgba(83,68,48,0.10);
    }
    .developer-tool-copy {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .developer-tool-logo {
      width: 36px;
      height: 36px;
      display: grid;
      place-items: center;
      flex: none;
      border: 1px solid rgba(67,78,63,0.1);
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 2px 8px rgba(50,53,46,0.12);
      color: #32352E;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0;
    }
    .developer-tool-logo svg {
      width: 20px;
      height: 20px;
      display: block;
      fill: currentColor;
    }
    .developer-tool-logo svg[viewBox="0 0 800 800"] {
      width: 22px;
      height: 22px;
    }
    .developer-tool-name {
      color: #32352E;
      font-size: 14px;
      font-weight: 650;
      line-height: 1.25;
      overflow-wrap: anywhere;
      white-space: normal;
    }
    .developer-tool-option input {
      width: 16px;
      height: 16px;
      flex: none;
      accent-color: #D06F25;
    }
    .default-installs-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .default-installs-footer p {
      margin: 0;
      color: rgba(67,78,63,0.55);
      font-size: 12px;
      line-height: 1.55;
    }
    .default-installs-actions {
      display: flex;
      flex: none;
      align-items: center;
      gap: 10px;
    }
    .default-installs-actions button {
      min-height: 44px;
      border: 1px solid #C9C4B8;
      border-radius: 14px;
      background: rgba(250,250,245,0.76);
      color: #32352E;
      cursor: pointer;
      font: inherit;
      font-size: 14px;
      font-weight: 650;
      padding: 0 18px;
    }
    .default-installs-actions button.primary {
      border-color: #434E3F;
      background: #434E3F;
      color: #fffdf6;
      box-shadow: 0 14px 30px rgba(63,74,58,0.18);
    }
    .default-installs-actions button.primary[data-loading="true"]::before {
      content: "";
      width: 15px;
      height: 15px;
      display: inline-block;
      margin-right: 8px;
      border: 2px solid rgba(255,253,246,0.42);
      border-top-color: #fffdf6;
      border-radius: 50%;
      vertical-align: -2px;
      animation: button-spin 700ms linear infinite;
    }
    .default-installs-error {
      display: none;
      border: 1px solid rgba(208,111,37,0.28);
      border-radius: 12px;
      background: rgba(208,111,37,0.10);
      color: #32352E;
      padding: 10px 12px;
      font-size: 13px;
      line-height: 1.5;
    }
    .default-installs-error.visible { display: block; }
    .settings-window { width: 100%; height: 100%; display: flex; flex-direction: column; }
    .settings-titlebar {
      min-height: 42px;
      display: grid;
      grid-template-columns: 52px 1fr 52px;
      align-items: center;
      border-bottom: 1px solid rgba(67,78,63,0.14);
      padding: 0 14px;
      background: rgba(252,252,248,0.94);
      user-select: none;
    }
    .settings-titlebar h2 { margin: 0; text-align: center; color: #32352E; font-size: 12px; font-weight: 650; }
    .traffic-lights { display: flex; gap: 6px; }
    .traffic-light { width: 12px; height: 12px; border-radius: 50%; opacity: 0.52; }
    .traffic-light.close { background: #ff5f57; }
    .traffic-light.minimize { background: #febc2e; }
    .traffic-light.maximize { background: #28c840; }
    .settings-layout { min-height: 0; flex: 1; display: flex; }
    .settings-sidebar {
      width: 208px;
      flex: none;
      display: flex;
      flex-direction: column;
      border-right: 1px solid rgba(67,78,63,0.14);
      background: rgba(252,252,248,0.58);
      padding: 10px 8px;
    }
    .settings-nav { display: grid; gap: 3px; }
    .settings-nav-item {
      min-height: 34px;
      display: flex;
      align-items: center;
      gap: 8px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: rgba(67,78,63,0.42);
      padding: 7px 9px;
      text-align: left;
      font: inherit;
      font-size: 13px;
    }
    .settings-nav-item.active { background: rgba(208,111,37,0.12); color: #32352E; font-weight: 700; }
    .settings-nav-status { margin-left: auto; color: rgba(67,78,63,0.52); font-size: 10px; line-height: 1.2; text-align: right; }
    .settings-nav-item:disabled .settings-nav-status:not(.completed) { display: none; }
    .settings-account-footer {
      display: flex;
      align-items: center;
      gap: 9px;
      margin-top: auto;
      border-top: 1px solid rgba(67,78,63,0.14);
      padding: 12px 4px 2px;
    }
    .settings-account-avatar { width: 30px; height: 30px; display: grid; place-items: center; border-radius: 50%; background: #434E3F; color: #fffdf6; font-size: 12px; font-weight: 750; }
    .settings-account-copy { min-width: 0; flex: 1; }
    .settings-account-name { overflow: hidden; color: #32352E; font-size: 12px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }
    .settings-account-detail { overflow: hidden; color: rgba(67,78,63,0.55); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
    .settings-sign-out { border: 0; background: transparent; color: rgba(67,78,63,0.66); cursor: pointer; font: inherit; font-size: 11px; }
    .settings-content { min-width: 0; flex: 1; overflow: hidden; background: rgba(252,252,248,0.88); }
    @keyframes button-spin { to { transform: rotate(360deg); } }
    @media (max-width: 860px) {
      .page { grid-template-columns: 1fr; }
      .story { min-height: 42vh; border-right: 0; border-bottom: 1px solid #D6D3C8; padding: 40px 24px; }
      .auth-panel { padding: 28px 20px 44px; }
      .auth-card { max-width: 440px; padding: 24px; }
      .auth-card.default-installs-card { max-width: 860px; }
      .developer-tools-header { align-items: flex-start; flex-direction: column; gap: 4px; }
      .developer-tools-header p { text-align: left; }
      .developer-tool-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .default-installs-footer { align-items: stretch; flex-direction: column; }
      .default-installs-actions { justify-content: flex-end; }
      body.default-installs-active .auth-panel { padding: 16px; }
      .auth-card.default-installs-card { width: 100%; height: calc(100vh - 32px); max-width: none; }
      .settings-sidebar { width: 180px; }
    }
    @media (max-width: 520px) {
      .install-title { font-size: 26px; }
      .developer-tool-grid { grid-template-columns: 1fr; }
      .default-installs-actions { flex-direction: column; }
      .default-installs-actions button { width: 100%; }
      body.default-installs-active .auth-panel { padding: 0; }
      .auth-card.default-installs-card { height: 100vh; border: 0; border-radius: 0; }
      .settings-layout { flex-direction: column; }
      .settings-sidebar { width: 100%; border-right: 0; border-bottom: 1px solid rgba(67,78,63,0.14); }
      .settings-nav { display: flex; flex-wrap: wrap; overflow-x: visible; }
      .settings-nav-item { flex: none; }
      .settings-nav-item.active { order: -1; }
      .settings-nav-status { display: none; }
      .settings-account-footer { order: -1; margin: 0 0 8px; border-top: 0; border-bottom: 1px solid rgba(67,78,63,0.14); padding: 2px 4px 10px; }
      .default-installs-state { gap: 10px; padding: 12px 16px 14px; }
      .developer-tools-panel { padding: 12px; }
      .developer-tools-header { margin-bottom: 8px; }
      .developer-tool-grid { gap: 6px; }
      .developer-tool-option { min-height: 56px; padding: 6px 10px; }
    }
  </style>
</head>
<body>
  <main class="page" data-matrix-platform-fallback-auth="true">
    <section class="story">
      <div class="story-inner">
        <div class="brand"><span class="logo">M</span><span>Matrix OS</span></div>
        <p class="eyebrow">${mode === 'sign-up' ? 'Free account' : 'Secure access'}</p>
        <h1>${modeLabel}</h1>
        <p class="lead">${modeDetail}</p>
        <div class="proof">
          ${freePlanStory ? freePlanStory.proofRows.map((row) => `<div class="proof-row"><span class="dot"></span><span>${row}</span></div>`).join('\n          ') : `<div class="proof-row"><span class="dot"></span><span>Signup stays free until you deliberately start hosted provisioning.</span></div>
          <div class="proof-row"><span class="dot"></span><span>The trial provisions an owner-controlled Matrix computer, not just a dashboard.</span></div>
          <div class="proof-row"><span class="dot"></span><span>Clerk handles account security and the payment step for the hosted runtime.</span></div>`}
        </div>
      </div>
    </section>
    <section class="auth-panel">
      <div class="auth-card">
        <div id="auth"><span class="loading">Loading...</span></div>
      </div>
    </section>
  </main>
  <script
    id="clerk-script"
    nonce="${scriptNonce}"
    async
    crossorigin="anonymous"
    data-clerk-publishable-key="${escapedPublishableKey}"
    src="${CLERK_SCRIPT_ORIGIN}/npm/@clerk/clerk-js@5/dist/clerk.browser.js"
    type="text/javascript"
  ></script>
  <script nonce="${scriptNonce}">
    var redirectTarget = ${redirectTargetJson};
    var deviceReturnTarget = ${deviceReturnTargetJson};
    var provisionHandoffTarget = deviceReturnTarget ? redirectTarget : '/';
    var signOutTarget = ${signOutTargetJson};
    var billingSetupTarget = ${billingSetupTargetJson};
    var SIGN_OUT_TIMEOUT_MS = ${BROWSER_CLERK_SIGN_OUT_TIMEOUT_MS};
    function normalizeRuntimeSlot(value) {
      return typeof value === 'string'
        && value.length <= 32
        && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)
        ? value
        : null;
    }
    function isRetryableAppSessionStatus(status) {
      return status === 402
        || status === 404
        || status === 408
        || status === 425
        || status === 429
        || status >= 500;
    }
    var requestedRuntime = normalizeRuntimeSlot(new URLSearchParams(redirectTarget.split('?')[1] || '').get('runtime'));
    var checkoutAttemptStorageKey = 'matrix.billing.checkoutAttemptAt';
    var checkoutAttemptMaxAgeMs = 30 * 60 * 1000;
    // Antigravity is offered but opt-in; defaults keep the original four agents.
    var availableDeveloperTools = ['codex', 'claude-code', 'opencode', 'pi', 'antigravity'];
    var defaultDeveloperTools = ['codex', 'claude-code', 'opencode', 'pi'];
    var developerToolNames = { codex: 'Codex', 'claude-code': 'Claude Code', opencode: 'OpenCode', pi: 'Pi', antigravity: 'Antigravity' };
    ${freePlanAuthScript(freePlanOptions)}
    var developerToolLogos = {
      codex: '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>OpenAI</title><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>',
      'claude-code': '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>Anthropic</title><path d="M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z"/></svg>',
      opencode: '<svg role="img" aria-labelledby="opencode-title" viewBox="0 0 300 300" fill="none" xmlns="http://www.w3.org/2000/svg"><title id="opencode-title">OpenCode</title><g transform="translate(30 0)"><path d="M180 240H60V120H180V240Z" fill="#F7F3EF"/><path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" fill="#181616"/></g></svg>',
      pi: '<svg role="img" viewBox="0 0 800 800" xmlns="http://www.w3.org/2000/svg"><title>Pi</title><rect width="800" height="800" rx="120" fill="#09090b"/><path fill="#fff" fill-rule="evenodd" d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"/><path fill="#fff" d="M517.36 400 H634.72 V634.72 H517.36 Z"/></svg>',
      antigravity: '<svg viewBox="17 17 101 101" fill="none" role="img" xmlns="http://www.w3.org/2000/svg"><title>Antigravity</title><g transform="translate(12 10)"><path d="M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z" fill="#3186FF"/><mask id="agy_auth_m" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="13" y="18" width="85" height="78"><path d="M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z" fill="black"/></mask><g mask="url(#agy_auth_m)"><g filter="url(#agy_auth_f0)"><ellipse cx="22.7873" cy="26.8098" rx="22.7873" ry="26.8098" transform="matrix(-0.112784 0.99362 -0.99362 -0.112781 66.2473 -15.5344)" fill="#FFE432"/></g><g filter="url(#agy_auth_f1)"><ellipse cx="96.491" cy="35.1231" rx="29.5007" ry="30.1492" transform="rotate(76.9243 96.491 35.1231)" fill="#FC413D"/></g><g filter="url(#agy_auth_f2)"><ellipse cx="9.02988" cy="41.6647" rx="30.832" ry="39.9417" transform="rotate(74.1257 9.02988 41.6647)" fill="#00B95C"/></g><g filter="url(#agy_auth_f3)"><ellipse cx="11.2212" cy="42.8915" rx="30.22" ry="33.2695" transform="rotate(45.6065 11.2212 42.8915)" fill="#00B95C"/></g><g filter="url(#agy_auth_f4)"><ellipse cx="75.7546" cy="104.822" rx="29.0177" ry="27.943" transform="rotate(76.9243 75.7546 104.822)" fill="#3186FF"/></g><g filter="url(#agy_auth_f5)"><ellipse cx="33.5661" cy="35.4043" rx="33.5661" ry="35.4043" transform="matrix(-0.409539 0.912293 -0.912294 -0.409537 101.25 -15.1674)" fill="#FBBC04"/></g><g filter="url(#agy_auth_f6)"><path d="M2.56802 149.695C-15.8116 142.48 15.5987 83.1163 23.4093 63.2203C31.22 43.3244 52.4514 33.0447 70.831 40.26C89.2107 47.4753 110.996 87.2162 103.185 107.112C95.3742 127.008 20.9477 156.91 2.56802 149.695Z" fill="#3186FF"/></g><g filter="url(#agy_auth_f7)"><path d="M113.934 75.8079C109.013 81.5509 96.1724 78.6224 85.253 69.2667C74.3335 59.911 69.4704 47.6711 74.391 41.928C79.3116 36.185 92.1525 39.1136 103.072 48.4692C113.991 57.8249 118.855 70.0648 113.934 75.8079Z" fill="#749BFF"/></g><g filter="url(#agy_auth_f8)"><ellipse cx="92.611" cy="23.7962" rx="44.2411" ry="27.5016" transform="rotate(34.0763 92.611 23.7962)" fill="#FC413D"/></g><g filter="url(#agy_auth_f9)"><ellipse cx="23.4949" cy="29.5887" rx="23.7071" ry="13.7869" transform="rotate(112.516 23.4949 29.5887)" fill="#FFEE48"/></g></g></g><defs><filter id="agy_auth_f0" x="2.49348" y="-26.5423" width="69.0899" height="61.2525" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="3.89034"/></filter><filter id="agy_auth_f1" x="28.7524" y="-32.0333" width="135.477" height="134.313" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="18.8078"/></filter><filter id="agy_auth_f2" x="-62.2884" y="-21.9253" width="142.637" height="127.18" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="15.9884"/></filter><filter id="agy_auth_f3" x="-52.5697" y="-20.8346" width="127.582" height="127.452" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="15.9884"/></filter><filter id="agy_auth_f4" x="17.3619" y="45.4646" width="116.786" height="118.715" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="15.1937"/></filter><filter id="agy_auth_f5" x="-7.44765" y="-60.4737" width="125.303" height="122.858" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="13.7698"/></filter><filter id="agy_auth_f6" x="-27.7086" y="13.3597" width="157.119" height="162.029" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="12.297"/></filter><filter id="agy_auth_f7" x="50.4638" y="16.981" width="87.3973" height="83.7738" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="11.0036"/></filter><filter id="agy_auth_f8" x="34.2604" y="-28.457" width="116.701" height="104.506" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="9.29385"/></filter><filter id="agy_auth_f9" x="-15.1522" y="-15.9493" width="77.2941" height="91.076" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="11.5027"/></filter></defs></svg>'
    };
    function hasTrustedCheckoutReturn() {
      try {
        var rawAttemptAt = window.sessionStorage.getItem(checkoutAttemptStorageKey);
        if (!rawAttemptAt) return false;
        var attemptAt = Number(rawAttemptAt);
        return Number.isFinite(attemptAt) && Date.now() - attemptAt <= checkoutAttemptMaxAgeMs;
      } catch (err) {
        console.warn('[matrix] Unable to read checkout attempt state', err instanceof Error ? err.message : String(err));
        return false;
      }
    }
    function stripCheckoutReturnParams() {
      try {
        var currentUrl = new URL(window.location.href);
        currentUrl.searchParams.delete('checkout');
        if (currentUrl.searchParams.get('billing') === 'success') currentUrl.searchParams.delete('billing');
        window.history.replaceState(null, '', currentUrl.pathname + currentUrl.search + currentUrl.hash);
      } catch (err) {
        console.warn('[matrix] Unable to clear checkout return state', err instanceof Error ? err.message : String(err));
      }
    }
    var checkoutReturnRequested = new URLSearchParams(window.location.search || '').get('checkout') === 'success';
    var checkoutJustCompleted = checkoutReturnRequested && hasTrustedCheckoutReturn();
    if (checkoutReturnRequested) stripCheckoutReturnParams();
    var provisionStarted = false;
    var billingConfirmationPolls = 0;
    var maxBillingConfirmationPolls = 60;
    var billingRetryTimeoutId = null;
    var appSessionRetryTimeoutId = null;
    var appSessionRetryDelayMs = 4000;
    var provisioningRetryError = 'Matrix could not start building this VPS. Try again.';
    var activeProvisionButton = null;
    var activeProvisionInputs = [];
    var activeProvisionError = null;
    var activeProvisionFree = false;
    var appearance = {
      variables: {
        colorPrimary: '#D06F25',
        colorBackground: 'transparent',
        colorText: '#32352E',
        colorTextSecondary: '#5C5A4F',
        colorInputBackground: 'rgba(250,250,245,0.74)',
        colorInputText: '#32352E',
        borderRadius: '0.875rem',
        fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
      },
      layout: {
        socialButtonsPlacement: 'top',
        socialButtonsVariant: 'blockButton',
        logoLinkUrl: 'https://matrix-os.com'
      },
      elements: {
        card: 'border-0 bg-transparent shadow-none p-0',
        header: 'text-left',
        formButtonPrimary: 'shadow-none',
        footerActionLink: 'font-medium'
      }
    };
    function clerkSignOutWithTimeout() {
      var timeoutId;
      return Promise.race([
        Promise.resolve(window.Clerk.signOut({ redirectUrl: signOutTarget })),
        new Promise(function(_, reject) {
          timeoutId = window.setTimeout(function() {
            var err = new Error('Clerk sign-out timed out');
            err.name = 'TimeoutError';
            reject(err);
          }, SIGN_OUT_TIMEOUT_MS);
        })
      ]).finally(function() {
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      });
    }
    function redirectAfterSignOutIssue(err) {
      console.warn('[matrix] Clerk.signOut did not finish', err instanceof Error ? err.name : String(typeof err));
      window.location.replace(signOutTarget);
    }
    ${appSessionSignOutScript}
    function renderSessionState(title, detail, primaryLabel, primaryHandler) {
      var el = document.getElementById('auth');
      setDefaultInstallsCard(false);
      el.innerHTML = '';

      var state = document.createElement('div');
      state.className = 'session-state';

      var heading = document.createElement('h2');
      heading.textContent = title;
      state.appendChild(heading);

      var detailText = document.createElement('p');
      detailText.textContent = detail;
      state.appendChild(detailText);

      var actions = document.createElement('div');
      actions.className = 'session-actions';

      var continueButton = document.createElement('button');
      continueButton.type = 'button';
      continueButton.className = 'primary';
      continueButton.textContent = primaryLabel;
      continueButton.addEventListener('click', primaryHandler);
      actions.appendChild(continueButton);

      var signOutButton = document.createElement('button');
      signOutButton.type = 'button';
      signOutButton.textContent = 'Sign out';
      signOutButton.addEventListener('click', function() {
        signOutButton.disabled = true;
        signOutButton.textContent = 'Signing out...';
        clearAppSessionBeforeSignOut(signOutButton)
          .then(function(cleared) {
            if (cleared === false) return;
            return clerkSignOutWithTimeout()
              .then(function() { window.location.replace(signOutTarget); })
              .catch(redirectAfterSignOutIssue);
          })
          .catch(function(err) { console.warn('[matrix] Sign-out failed', err instanceof Error ? err.name : String(typeof err)); });
      });
      actions.appendChild(signOutButton);

      state.appendChild(actions);
      el.appendChild(state);
    }
    function showLoadingState(message) {
      var el = document.getElementById('auth');
      setDefaultInstallsCard(false);
      el.innerHTML = '';
      var loading = document.createElement('span');
      loading.className = 'loading';
      loading.textContent = message;
      el.appendChild(loading);
    }
    function showSignedInRecoveryState() {
      renderSessionState(
        'Session needs a refresh',
        'Matrix could not connect your browser session to a Matrix computer. Try again, or sign out if you are testing a different account.',
        'Try again',
        continueWithClerkSession
      );
    }
    function showNoRuntimeState() {
      if (!freePlanAvailable) {
        showDefaultInstallsState(false);
        return;
      }
      showLoadingState('Loading...');
      resolveFreePlanSetup().then(function(freePlan) { showDefaultInstallsState(freePlan); });
    }
    // With Stripe billing on, a Free-eligible owner with no computer yet gets 402
    // from app-session too: the journey decides between free setup and billing.
    function showFreeSetupOrBilling() {
      if (!freePlanAvailable) {
        openBillingSettingsFromClerkSession();
        return;
      }
      showLoadingState('Loading...');
      resolveFreePlanSetup().then(function(freePlan) {
        if (freePlan) showDefaultInstallsState(true);
        else openBillingSettingsFromClerkSession();
      });
    }
    function showDefaultInstallsState(freePlan) {
      var el = document.getElementById('auth');
      setDefaultInstallsCard(true);
      el.innerHTML = '';
      var selectedTools = freePlan ? freePlanToolIds.slice() : defaultDeveloperTools.slice();
      var unavailableUntilReady = freePlan ? 'Unavailable until your computer is ready' : 'Unavailable until your VPS is ready';

      var state = document.createElement('div');
      state.className = 'settings-window';

      var titleBar = document.createElement('header');
      titleBar.className = 'settings-titlebar';
      var trafficLights = document.createElement('div');
      trafficLights.className = 'traffic-lights';
      ['close', 'minimize', 'maximize'].forEach(function(kind) {
        var light = document.createElement('span');
        light.className = 'traffic-light ' + kind;
        light.setAttribute('aria-hidden', 'true');
        trafficLights.appendChild(light);
      });
      titleBar.appendChild(trafficLights);
      var title = document.createElement('h2');
      title.textContent = 'Settings';
      titleBar.appendChild(title);
      titleBar.appendChild(document.createElement('span'));
      state.appendChild(titleBar);

      var layout = document.createElement('div');
      layout.className = 'settings-layout';
      var sidebar = document.createElement('aside');
      sidebar.className = 'settings-sidebar';
      var nav = document.createElement('nav');
      nav.className = 'settings-nav';
      nav.setAttribute('aria-label', 'Settings sections');

      ['Appearance', 'Integrations'].forEach(function(labelText) {
        var unavailableItem = document.createElement('button');
        unavailableItem.type = 'button';
        unavailableItem.className = 'settings-nav-item';
        unavailableItem.disabled = true;
        unavailableItem.textContent = labelText;
        var unavailableStatus = document.createElement('span');
        unavailableStatus.className = 'settings-nav-status';
        unavailableStatus.textContent = unavailableUntilReady;
        unavailableItem.appendChild(unavailableStatus);
        nav.appendChild(unavailableItem);
      });

      var billingItem = document.createElement('button');
      billingItem.type = 'button';
      billingItem.className = 'settings-nav-item';
      billingItem.disabled = true;
      billingItem.textContent = 'Billing';
      var billingStatus = document.createElement('span');
      billingStatus.className = 'settings-nav-status completed';
      billingStatus.textContent = freePlan ? 'Free plan' : 'Completed';
      billingItem.appendChild(billingStatus);
      nav.appendChild(billingItem);

      var activeItem = document.createElement('button');
      activeItem.type = 'button';
      activeItem.className = 'settings-nav-item active';
      activeItem.setAttribute('aria-current', 'page');
      activeItem.textContent = 'Default installs';
      nav.appendChild(activeItem);

      ['System'].forEach(function(labelText) {
        var unavailableItem = document.createElement('button');
        unavailableItem.type = 'button';
        unavailableItem.className = 'settings-nav-item';
        unavailableItem.disabled = true;
        unavailableItem.textContent = labelText;
        var unavailableStatus = document.createElement('span');
        unavailableStatus.className = 'settings-nav-status';
        unavailableStatus.textContent = unavailableUntilReady;
        unavailableItem.appendChild(unavailableStatus);
        nav.appendChild(unavailableItem);
      });
      sidebar.appendChild(nav);

      var accountFooter = document.createElement('footer');
      accountFooter.className = 'settings-account-footer';
      var accountAvatar = document.createElement('span');
      accountAvatar.className = 'settings-account-avatar';
      accountAvatar.textContent = 'M';
      accountFooter.appendChild(accountAvatar);
      var accountCopy = document.createElement('div');
      accountCopy.className = 'settings-account-copy';
      var accountName = document.createElement('div');
      accountName.className = 'settings-account-name';
      accountName.textContent = window.Clerk.user && (window.Clerk.user.fullName || window.Clerk.user.username) || 'Matrix account';
      accountCopy.appendChild(accountName);
      var accountDetail = document.createElement('div');
      accountDetail.className = 'settings-account-detail';
      accountDetail.textContent = window.Clerk.user && window.Clerk.user.primaryEmailAddress && window.Clerk.user.primaryEmailAddress.emailAddress || 'Signed in';
      accountCopy.appendChild(accountDetail);
      accountFooter.appendChild(accountCopy);
      var signOutButton = document.createElement('button');
      signOutButton.type = 'button';
      signOutButton.className = 'settings-sign-out';
      signOutButton.textContent = 'Sign out';
      signOutButton.addEventListener('click', function() {
        signOutButton.disabled = true;
        signOutButton.textContent = 'Signing out...';
        clearAppSessionBeforeSignOut(signOutButton)
          .then(function(cleared) {
            if (cleared === false) return;
            return clerkSignOutWithTimeout()
              .then(function() { window.location.replace(signOutTarget); })
              .catch(redirectAfterSignOutIssue);
          })
          .catch(function(err) { console.warn('[matrix] Sign-out failed', err instanceof Error ? err.name : String(typeof err)); });
      });
      accountFooter.appendChild(signOutButton);
      sidebar.appendChild(accountFooter);
      layout.appendChild(sidebar);

      var settingsContent = document.createElement('main');
      settingsContent.className = 'settings-content';
      var content = document.createElement('div');
      content.className = 'default-installs-state';

      var hero = document.createElement('section');
      hero.className = 'install-hero';
      var kicker = document.createElement('p');
      kicker.className = 'install-kicker';
      kicker.textContent = 'Default installs';
      hero.appendChild(kicker);
      var heading = document.createElement('h2');
      heading.className = 'install-title';
      heading.textContent = 'Choose what Matrix installs first';
      hero.appendChild(heading);

      var detailText = document.createElement('p');
      detailText.className = 'install-detail';
      detailText.textContent = freePlan ? 'Matrix preinstalls coding agents on your free computer.' : 'Choose command-line agents to preinstall on this VPS.';
      hero.appendChild(detailText);
      content.appendChild(hero);

      var toolsPanel = document.createElement('section');
      toolsPanel.className = 'developer-tools-panel';
      var toolsHeader = document.createElement('div');
      toolsHeader.className = 'developer-tools-header';
      var toolsHeading = document.createElement('h3');
      toolsHeading.textContent = 'Developer tools';
      toolsHeader.appendChild(toolsHeading);
      var toolsDetail = document.createElement('p');
      toolsDetail.textContent = freePlan ? freePlanCopy.preinstalls : 'Choose command-line agents to preinstall on this VPS.';
      toolsHeader.appendChild(toolsDetail);
      toolsPanel.appendChild(toolsHeader);

      var toolList = document.createElement('div');
      toolList.className = 'developer-tool-grid';
      // Free computers show their fixed pair; paid VPSes list every tool, defaults checked.
      (freePlan ? selectedTools.slice() : availableDeveloperTools).forEach(function(tool) {
        var initiallySelected = selectedTools.indexOf(tool) !== -1;
        var label = document.createElement('label');
        label.className = initiallySelected ? 'developer-tool-option selected' : 'developer-tool-option';
        var copy = document.createElement('span');
        copy.className = 'developer-tool-copy';
        var logo = document.createElement('span');
        logo.className = 'developer-tool-logo';
        logo.setAttribute('aria-hidden', 'true');
        logo.innerHTML = developerToolLogos[tool] || '';
        var text = document.createElement('span');
        text.className = 'developer-tool-name';
        text.textContent = developerToolNames[tool] || tool;
        copy.appendChild(logo);
        copy.appendChild(text);
        label.appendChild(copy);
        toolList.appendChild(label);
        // Free computers preinstall a fixed pair: shown, not chosen.
        if (freePlan) return;
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = initiallySelected;
        input.setAttribute('aria-label', text.textContent);
        input.addEventListener('change', function() {
          if (input.checked) {
            if (selectedTools.indexOf(tool) === -1) selectedTools.push(tool);
            label.classList.add('selected');
          } else {
            selectedTools = selectedTools.filter(function(selected) { return selected !== tool; });
            label.classList.remove('selected');
          }
        });
        label.appendChild(input);
      });
      toolsPanel.appendChild(toolList);
      content.appendChild(toolsPanel);

      var inlineError = document.createElement('p');
      inlineError.className = 'default-installs-error';
      inlineError.setAttribute('role', 'alert');
      content.appendChild(inlineError);

      var footer = document.createElement('div');
      footer.className = 'default-installs-footer';
      var footerText = document.createElement('p');
      footerText.textContent = freePlan ? freePlanCopy.sleep : 'CLI login happens after the VPS is ready. Tool authentication is completed inside each CLI.';
      footer.appendChild(footerText);
      var actions = document.createElement('div');
      actions.className = 'default-installs-actions';
      var buildButton = document.createElement('button');
      buildButton.type = 'button';
      buildButton.className = 'primary';
      buildButton.textContent = freePlan ? freePlanCopy.setupLabel : 'Build VPS';
      buildButton.addEventListener('click', function() {
        startProvisioningFromClerkSession(selectedTools.slice());
      });
      actions.appendChild(buildButton);
      footer.appendChild(actions);
      content.appendChild(footer);
      settingsContent.appendChild(content);
      layout.appendChild(settingsContent);
      state.appendChild(layout);
      el.appendChild(state);
      activeProvisionButton = buildButton;
      activeProvisionInputs = Array.prototype.slice.call(toolList.querySelectorAll('input'));
      activeProvisionError = inlineError;
      activeProvisionFree = freePlan;
    }
    function setProvisionControls(loading, errorMessage) {
      if (activeProvisionButton) {
        activeProvisionButton.disabled = loading;
        activeProvisionButton.dataset.loading = loading ? 'true' : 'false';
        activeProvisionButton.textContent = activeProvisionFree
          ? (loading ? freePlanCopy.settingUpLabel : errorMessage ? freePlanCopy.retryLabel : freePlanCopy.setupLabel)
          : (loading ? 'Building VPS...' : 'Build VPS');
      }
      activeProvisionInputs.forEach(function(input) { input.disabled = loading; });
      if (activeProvisionError) {
        activeProvisionError.textContent = errorMessage || '';
        activeProvisionError.classList.toggle('visible', Boolean(errorMessage));
      }
    }
    function setDefaultInstallsCard(active) {
      var el = document.getElementById('auth');
      var card = el ? el.closest('.auth-card') : null;
      if (!card) return;
      if (active) {
        card.classList.add('default-installs-card');
        document.body.classList.add('default-installs-active');
      } else {
        card.classList.remove('default-installs-card');
        document.body.classList.remove('default-installs-active');
        activeProvisionButton = null;
        activeProvisionInputs = [];
        activeProvisionError = null;
        activeProvisionFree = false;
      }
    }
    function showBillingRequiredState() {
      showLoadingState('Opening Billing settings...');
      openBillingSettingsFromClerkSession();
    }
    var billingSetupRetryStorageKey = 'matrix.billing.setupRetryCount';
    var maxBillingSetupReloads = 3;
    function readBillingSetupRetryCount() {
      try {
        var raw = window.sessionStorage.getItem(billingSetupRetryStorageKey);
        var count = raw ? Number(raw) : 0;
        return Number.isFinite(count) && count > 0 ? count : 0;
      } catch (err) {
        console.warn('[matrix] Unable to read billing setup retry state', err instanceof Error ? err.message : String(err));
        return 0;
      }
    }
    function writeBillingSetupRetryCount(count) {
      try {
        window.sessionStorage.setItem(billingSetupRetryStorageKey, String(count));
      } catch (err) {
        console.warn('[matrix] Unable to write billing setup retry state', err instanceof Error ? err.message : String(err));
      }
    }
    function clearBillingSetupRetryCount() {
      try {
        window.sessionStorage.removeItem(billingSetupRetryStorageKey);
      } catch (err) {
        console.warn('[matrix] Unable to clear billing setup retry state', err instanceof Error ? err.message : String(err));
      }
    }
    function showBillingSetupRetryLimitState() {
      renderSessionState(
        'Billing settings are still loading',
        'Matrix is reconnecting the billing settings panel. Try again after a moment.',
        'Try again',
        function() {
          clearBillingSetupRetryCount();
          window.location.reload();
        }
      );
    }
    function billingSetupPath() {
      var url = new URL(billingSetupTarget);
      if (url.origin === window.location.origin) return url.pathname + url.search;
      return url.toString();
    }
    function openBillingSettingsFromClerkSession() {
      var target = billingSetupPath();
      if (window.location.pathname + window.location.search === target) {
        var retryCount = readBillingSetupRetryCount();
        if (retryCount >= maxBillingSetupReloads) {
          showBillingSetupRetryLimitState();
          return;
        }
        writeBillingSetupRetryCount(retryCount + 1);
        window.setTimeout(function() { window.location.reload(); }, 2000 + retryCount * 1000);
        return;
      }
      clearBillingSetupRetryCount();
      window.location.replace(target);
    }
    function showProvisionRetryError(message) {
      provisionStarted = false;
      checkoutJustCompleted = false;
      var fallback = activeProvisionFree ? freePlanCopy.setupRetry : provisioningRetryError;
      setProvisionControls(false, typeof message === 'string' ? message : fallback);
    }
    function showProvisionStartFailure(res) {
      if (!activeProvisionFree) {
        showProvisionRetryError();
        return null;
      }
      return freeProvisionFailureMessage(res).then(showProvisionRetryError);
    }
    function waitForAppSession(afterProvision) {
      showLoadingState('Finishing your Matrix computer...');
      if (appSessionRetryTimeoutId !== null) return;
      appSessionRetryTimeoutId = window.setTimeout(function() {
        appSessionRetryTimeoutId = null;
        continueWithClerkSession(afterProvision);
      }, appSessionRetryDelayMs);
    }
    function retryProvisioningAfterBillingDelay(developerTools) {
      billingConfirmationPolls += 1;
      if (billingConfirmationPolls > maxBillingConfirmationPolls) {
        provisionStarted = false;
        checkoutJustCompleted = false;
        showBillingRequiredState();
        return;
      }
      provisionStarted = false;
      setProvisionControls(false, null);
      billingRetryTimeoutId = window.setTimeout(function() {
        billingRetryTimeoutId = null;
        startProvisioningFromClerkSession(developerTools);
      }, 8000);
    }
    function startProvisioningFromClerkSession(selectedDeveloperTools) {
      if (provisionStarted) return;
      if (billingRetryTimeoutId !== null) {
        window.clearTimeout(billingRetryTimeoutId);
        billingRetryTimeoutId = null;
      }
      var developerTools = Array.isArray(selectedDeveloperTools) ? selectedDeveloperTools.slice() : defaultDeveloperTools.slice();
      provisionStarted = true;
      setProvisionControls(true, null);
      if (!window.Clerk.session) {
        showProvisionRetryError();
        return;
      }
      window.Clerk.session.getToken()
        .then(function(token) {
          if (!token) {
            showProvisionRetryError();
            return null;
          }
          return fetch('/api/auth/provision-runtime', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json'
            },
            // The free plan's preinstalls are fixed server-side, so its request names no tools.
            body: JSON.stringify({
              developerTools: activeProvisionFree ? undefined : developerTools,
              runtime: requestedRuntime || undefined
            }),
            credentials: 'same-origin',
            signal: AbortSignal.timeout(10000)
          });
        })
        .then(function(res) {
          if (!res) return null;
          if (res.ok) {
            billingConfirmationPolls = 0;
            continueWithClerkSession(true);
            return null;
          }
          if (res.status === 402) {
            if (checkoutJustCompleted) {
              retryProvisioningAfterBillingDelay(developerTools);
              return null;
            }
            provisionStarted = false;
            showBillingRequiredState();
            return null;
          }
          if (res.status === 409) {
            return res.json().catch(function(err) {
              console.warn('[matrix] Unable to parse provisioning conflict response', err instanceof Error ? err.name : String(typeof err));
              return null;
            }).then(function(body) {
              if (body && body.code === 'provisioning_conflict') {
                billingConfirmationPolls = 0;
                continueWithClerkSession(true);
                return;
              }
              showProvisionRetryError();
            });
          }
          return showProvisionStartFailure(res);
        })
        .catch(function(err) {
          console.error('[matrix] Runtime provisioning failed', err instanceof Error ? err.name : String(typeof err));
          if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
            billingConfirmationPolls = 0;
            continueWithClerkSession(true);
            return;
          }
          showProvisionRetryError();
        });
    }
    function continueWithClerkSession(afterProvision) {
      var provisioningAccepted = afterProvision === true;
      var passiveCheckoutContinuation = provisioningAccepted || checkoutJustCompleted;
      var passiveRuntimeContinuation = passiveCheckoutContinuation || Boolean(deviceReturnTarget);
      if (!window.Clerk.session) {
        if (provisioningAccepted) showProvisionRetryError();
        else showSignedInRecoveryState();
        return;
      }
      window.Clerk.session.getToken()
        .then(function(token) {
          if (!token) {
            if (provisioningAccepted) showProvisionRetryError();
            else showSignedInRecoveryState();
            return null;
          }
          var sessionRedirectTarget = provisioningAccepted ? provisionHandoffTarget : redirectTarget;
          return fetch('/api/auth/app-session', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ redirectTo: sessionRedirectTarget, runtime: requestedRuntime || undefined }),
            credentials: 'same-origin',
            signal: AbortSignal.timeout(10000)
          });
        })
        .then(function(res) {
          if (!res) return null;
          if (res.ok) return res.json();
          if (res.status === 404) {
            if (passiveRuntimeContinuation) {
              waitForAppSession(provisioningAccepted);
              return null;
            }
            showNoRuntimeState();
            return null;
          }
          if (res.status === 402) {
            if (passiveCheckoutContinuation) waitForAppSession(provisioningAccepted);
            else showFreeSetupOrBilling();
            return null;
          }
          if (passiveRuntimeContinuation && isRetryableAppSessionStatus(res.status)) waitForAppSession(provisioningAccepted);
          else showSignedInRecoveryState();
          return null;
        })
        .then(function(payload) {
          if (!payload) return;
          if (appSessionRetryTimeoutId !== null) {
            window.clearTimeout(appSessionRetryTimeoutId);
            appSessionRetryTimeoutId = null;
          }
          window.location.replace(provisioningAccepted ? provisionHandoffTarget : (deviceReturnTarget || payload.redirectTo || redirectTarget));
        })
        .catch(function(err) {
          console.error('[matrix] Clerk session exchange failed', err instanceof Error ? err.name : String(typeof err));
          if (passiveRuntimeContinuation) waitForAppSession(provisioningAccepted);
          else showSignedInRecoveryState();
        });
    }
    function initClerk() {
      window.Clerk.load({ signInUrl: '/sign-in', signUpUrl: '/sign-up' }).then(function() {
        if (window.Clerk.user) {
          continueWithClerkSession();
          return;
        }
        var el = document.getElementById('auth');
        el.innerHTML = '';
        if ('${mode}' === 'sign-up') {
          window.Clerk.mountSignUp(el, {
            signInUrl: '/sign-in',
            forceRedirectUrl: redirectTarget,
            fallbackRedirectUrl: redirectTarget,
            signUpForceRedirectUrl: redirectTarget,
            signUpFallbackRedirectUrl: redirectTarget,
            appearance: appearance
          });
        } else {
          window.Clerk.mountSignIn(el, {
            signUpUrl: '/sign-up',
            forceRedirectUrl: redirectTarget,
            fallbackRedirectUrl: redirectTarget,
            signInForceRedirectUrl: redirectTarget,
            signInFallbackRedirectUrl: redirectTarget,
            appearance: appearance
          });
        }
      });
    }
    if (window.Clerk) {
      initClerk();
    } else {
      document.getElementById('clerk-script').addEventListener('load', initClerk);
    }
  </script>
</body>
</html>`;
}

export function getNoContainerPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<script src="/billing/tracking.js"></script>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Matrix OS</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background:
        radial-gradient(circle at 50% 46%, rgba(196, 162, 101, 0.16), transparent 32%),
        linear-gradient(180deg, #fffdf6 0%, #f4efe4 100%);
      color: #2f392c;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 28px;
    }
    main {
      width: min(620px, 100%);
      display: grid;
      justify-items: center;
      gap: 26px;
      text-align: center;
    }
    .mark {
      width: 74px;
      height: 74px;
      border-radius: 24px;
      border: 1px solid rgba(47, 57, 44, 0.18);
      position: relative;
      background: rgba(255, 255, 255, 0.42);
      box-shadow: 0 24px 70px rgba(47, 57, 44, 0.12);
    }
    .mark::before {
      content: "";
      position: absolute;
      inset: 11px;
      border-radius: 18px;
      border: 2px solid rgba(47, 57, 44, 0.16);
      border-top-color: #c4a265;
      animation: spin 1.3s linear infinite;
    }
    .mark::after {
      content: "M";
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      font-size: 30px;
      font-weight: 700;
      color: #2f392c;
    }
    h1 {
      margin: 0;
      font-size: clamp(34px, 8vw, 68px);
      font-weight: 500;
      line-height: 0.96;
      text-transform: uppercase;
      letter-spacing: 0;
    }
    p {
      max-width: 520px;
      color: rgba(47, 57, 44, 0.68);
      font-size: 16px;
      line-height: 1.65;
      margin: 0;
    }
    .status {
      min-height: 34px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border: 1px solid rgba(47, 57, 44, 0.12);
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.48);
      padding: 7px 12px;
      color: rgba(47, 57, 44, 0.72);
      font-size: 13px;
      box-shadow: 0 12px 40px rgba(47, 57, 44, 0.08);
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .mark::before { animation-duration: 1ms; animation-iteration-count: 1; }
    }
  </style>
</head>
<body>
  <main>
    <div class="mark" aria-hidden="true"></div>
    <h1>Preparing Matrix OS</h1>
    <p>Your cloud computer is not ready yet. Matrix will bring you here automatically as soon as provisioning finishes.</p>
    <p class="status">Computer status: pending</p>
  </main>
</body>
</html>`;
}

export { getVpsBootPage } from './vps-boot-page.js';

export type RuntimePickerMachine = UserMachineRecord & {
  displayVersion: string;
};

export function getRuntimePickerPage(input: {
  machines: RuntimePickerMachine[];
  selectedHandle: string | null;
}): string {
  const rows = input.machines.map((machine) => {
    const isSelected = machine.handle === input.selectedHandle;
    const version = machine.displayVersion;
    const title = machine.runtimeSlot === 'primary' ? 'Main Computer' : `${machine.runtimeSlot} Computer`;
    const started = new Date(machine.provisionedAt).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const statusClass = machine.status === 'running' ? 'good' : machine.status === 'failed' ? 'bad' : 'wait';
    return `<a class="machine ${isSelected ? 'selected' : ''}" href="/vm/${encodeURIComponent(machine.handle)}">
      <div class="topline">
        <div>
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(machine.handle)}</span>
        </div>
        <em class="${statusClass}">${escapeHtml(machine.status)}</em>
      </div>
      <div class="details">
        <span>${escapeHtml(version)}</span>
        <span>Created ${escapeHtml(started)}</span>
      </div>
    </a>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<script src="/billing/tracking.js"></script>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Select Matrix OS Machine</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #2f392c;
      background:
        radial-gradient(circle at 50% 42%, rgba(196, 162, 101, 0.12), transparent 31%),
        linear-gradient(180deg, #fffdf6 0%, #f5efe2 100%);
      display: grid;
      place-items: center;
      padding: 28px;
    }
    main { width: min(940px, 100%); }
    header { margin-bottom: 22px; }
    .eyebrow { color: rgba(47, 57, 44, 0.62); font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.22em; margin-bottom: 10px; }
    h1 {
      margin: 0;
      font-size: clamp(32px, 6vw, 64px);
      font-weight: 500;
      line-height: 0.98;
      text-transform: uppercase;
      background: linear-gradient(90deg, #2f392c 0%, #2f392c 24%, #c4a265 50%, #2f392c 76%, #2f392c 100%);
      background-size: 300% 100%;
      background-clip: text;
      -webkit-background-clip: text;
      color: transparent;
      animation: shimmer 8s ease-in-out infinite, glow 8s ease-in-out infinite;
    }
    p { color: rgba(47, 57, 44, 0.68); font-size: 16px; line-height: 1.6; max-width: 620px; margin: 14px 0 0; }
    .list { display: grid; gap: 12px; margin-top: 24px; }
    .machine {
      display: block;
      color: inherit;
      text-decoration: none;
      background: rgba(255, 255, 255, 0.64);
      border: 1px solid rgba(47, 57, 44, 0.12);
      border-radius: 8px;
      padding: 18px;
      box-shadow: 0 18px 60px rgba(47, 57, 44, 0.10);
      backdrop-filter: blur(16px);
      transition: transform 140ms ease, border-color 140ms ease, background 140ms ease;
    }
    .machine:hover { transform: translateY(-1px); border-color: rgba(196, 162, 101, 0.55); background: rgba(255, 255, 255, 0.82); }
    .machine.selected { border-color: rgba(196, 162, 101, 0.82); }
    .topline { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
    strong { display: block; font-size: 20px; text-transform: capitalize; }
    .topline span { display: block; color: rgba(47, 57, 44, 0.62); font-size: 14px; margin-top: 4px; }
    em {
      flex: 0 0 auto;
      border-radius: 999px;
      padding: 6px 10px;
      font-size: 12px;
      font-style: normal;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    em.good { color: #075f3b; background: rgba(223, 246, 232, 0.9); }
    em.wait { color: #74520a; background: rgba(255, 240, 199, 0.92); }
    em.bad { color: #8a1f2b; background: rgba(255, 225, 229, 0.92); }
    .details {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 14px;
    }
    .details span {
      min-height: 30px;
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      background: rgba(47, 57, 44, 0.06);
      color: rgba(47, 57, 44, 0.78);
      padding: 6px 10px;
      font-size: 13px;
      white-space: nowrap;
    }
    @media (max-width: 560px) {
      body { padding: 18px; place-items: start center; }
      .topline { align-items: flex-start; }
      .details span { width: 100%; justify-content: space-between; }
    }
    @keyframes shimmer {
      0%, 100% { background-position: 200% 0; }
      50% { background-position: -100% 0; }
    }
    @keyframes glow {
      0%, 100% { filter: brightness(1); }
      50% { filter: brightness(1.12); }
    }
    @media (prefers-reduced-motion: reduce) {
      h1 { animation-duration: 1ms; animation-iteration-count: 1; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div class="eyebrow">Switch Computer</div>
      <h1>Choose your Matrix OS computer</h1>
      <p>Use your main computer for daily work, or jump into a named test VM when validating a risky feature.</p>
    </header>
    <section class="list" aria-label="Available Matrix OS machines">
      ${rows}
    </section>
  </main>
</body>
</html>`;
}
