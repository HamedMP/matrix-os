import { createHash } from 'node:crypto';
import { rabbitMarkSvg } from '@matrix-os/brand/marks';
import { STUDIO_TOKENS } from '@matrix-os/brand/studio';
import { HARNESS_LABELS, REMOVAL_PLACEHOLDERS, summarizeRemovals, type RunShareSnapshot } from '@matrix-os/contracts/growth';
import { escapeHtml } from '../html-escaping.js';

const theme = STUDIO_TOKENS.light;
const pageStyle = `
* { box-sizing: border-box }
body { margin: 0; background: ${theme['surface-sunken']}; color: ${theme['text-primary']}; font: 13px/18px Geist, system-ui, sans-serif }
.share-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 18px 32px }
.brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 600 }
.rabbit { height: 24px; width: auto; color: ${theme['logo-mark']} }
.share-layout { width: min(1040px, calc(100% - 48px)); margin: 0 auto; padding: clamp(40px, 24vh, 220px) 0 48px;
  display: grid; grid-template-columns: minmax(0, 680px) minmax(0, 320px); gap: 40px; align-items: start; overflow-wrap: anywhere }
.share-error { width: min(680px, calc(100% - 48px)); margin: 48px auto }
h1 { margin: 16px 0 12px; font-size: 28px; line-height: 34px; font-weight: 600 }
h2 { margin: 8px 0 10px; font-size: 15px; line-height: 20px; font-weight: 600 }
.by { display: flex; align-items: center; gap: 8px; margin: 0; color: ${theme['text-muted']}; font-size: 12px }
.avatar, .steps li::before { flex: 0 0 24px; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-size: 11px }
.avatar { color: ${theme['tint-text-info']}; background: ${theme['tint-info']} }
.metrics { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 12px; padding: 0; list-style: none }
.metrics li, .redaction { padding: 2px 6px; border-radius: ${theme['radius-sm']}; background: ${theme['surface-hover']}; color: ${theme['text-muted']}; font: 11px/14px Geist, system-ui, sans-serif }
.metrics .passed { color: ${theme['tint-text-done']}; background: ${theme['tint-done']} }
.card { border: 1px solid ${theme['border-default']}; border-radius: ${theme['radius-xl']}; background: ${theme['surface-base']} }
.steps { margin: 0; padding: 20px 16px; list-style: none; counter-reset: step; display: grid; gap: 14px }
.steps li { counter-increment: step; display: flex; align-items: flex-start; gap: 10px; line-height: 24px }
.steps li::before { content: counter(step); color: ${theme['tint-text-done']}; background: ${theme['tint-done']} }
.meta, .signup p { color: ${theme['text-muted']} }
.meta { margin: 12px 0 0; font-size: 11px }
.signup { padding: 20px }
.signup .rabbit { height: 28px }
.signup p { margin: 0 0 12px; font-size: 12px }
.cta { display: grid; place-items: center; min-height: 28px; padding: 4px 10px; border: 1px solid transparent;
  border-radius: ${theme['radius-md']}; background: ${theme['action-primary']}; color: ${theme['action-primary-fg']};
  text-decoration: none; font-weight: 500; text-align: center }
.cta-top { min-height: 24px; background: ${theme['surface-base']}; color: ${theme['text-primary']}; border-color: ${theme['border-strong']}; font-size: 12px }
.cta:focus-visible { outline: 2px solid ${theme.ring}; outline-offset: 3px }
@media (max-width: 760px) {
  .share-header { padding: 16px }
  .share-layout { width: calc(100% - 32px); grid-template-columns: minmax(0, 1fr); gap: 24px; padding-top: 40px }
  h1 { font-size: 23px; line-height: 30px }
}
`;
const styleHash = createHash('sha256').update(pageStyle).digest('base64');

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function runShareResponse(title: string, body: string, indexable: boolean, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="What an agent did on Matrix OS"><style>${pageStyle}</style></head>
<body>${body}</body></html>`, {
    status,
    headers: { ...headers, ...(indexable ? {} : { 'X-Robots-Tag': 'noindex, nofollow' }) },
  });
}

function renderStep(step: string): string {
  let text = escapeHtml(step);
  for (const placeholder of Object.values(REMOVAL_PLACEHOLDERS)) {
    const marker = escapeHtml(placeholder);
    text = text.replaceAll(marker, `<span class="redaction">${marker}</span>`);
  }
  return `<li><div>${text}</div></li>`;
}

export function renderRunSharePage(input: { snapshot: RunShareSnapshot; bylineName: string | null; createdAt: string; refCode: string | null }): string {
  const { snapshot } = input;
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(input.createdAt));
  const name = input.bylineName ?? 'Someone';
  const initials = escapeHtml(Array.from(name)[0] ?? '?');
  const minutes = Math.max(1, Math.round(snapshot.durationSeconds / 60));
  const tests = snapshot.tests;
  const testSummary = tests && (tests.failed ? `${tests.passed} passed, ${tests.failed} failed` : `${tests.passed} tests passing`);
  const files = snapshot.filesChanged;
  const cta = escapeHtml(`https://matrix-os.com/${input.refCode ? `r/${encodeURIComponent(input.refCode)}` : ''}`);
  return `<header class="share-header">
<div class="brand">${rabbitMarkSvg('rabbit')}<span>Matrix OS</span></div>
<a class="cta cta-top" href="${cta}">Start free</a></header>
<main class="share-layout">
<article>
<p class="by"><span class="avatar" aria-hidden="true">${initials}</span><span>${escapeHtml(name)} · with ${escapeHtml(HARNESS_LABELS[snapshot.harness])} on Matrix · ${escapeHtml(date)}</span></p>
<h1>${escapeHtml(snapshot.title)}</h1>
<ul class="metrics" aria-label="Run summary"><li>${minutes} min</li>${testSummary ? `<li${tests?.failed === 0 ? ' class="passed"' : ''}>${escapeHtml(testSummary)}</li>` : ''}${files !== undefined ? `<li>${files} ${files === 1 ? 'file' : 'files'} changed</li>` : ''}</ul>
<ol class="steps card" role="list">${snapshot.steps.map(renderStep).join('')}</ol>
<p class="meta">Private details removed: ${escapeHtml(summarizeRemovals(snapshot.removals))}</p>
</article>
<aside class="signup card">${rabbitMarkSvg('rabbit')}
<h2>Get your own agent computer</h2>
<p>Start free on cloud or your machines.</p>
<a class="cta" href="${cta}">Start free</a>
</aside>
</main>`;
}
