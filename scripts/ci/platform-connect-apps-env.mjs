#!/usr/bin/env node

// Only non-secret installation metadata is available to this process. Consent and
// retirement are separate per-owner decisions in the platform flag resolver.
const env = process.env;
const mode = process.argv[2] ?? 'validate';
const plain = [];
const secrets = [];
const workspace = ['DRIVE', 'CALENDAR', 'DOCS', 'SHEETS', 'CONTACTS', 'SLIDES'];

function fail(field) {
  console.error('Invalid or incomplete Connect Apps configuration for ' + field);
  process.exit(1);
}

// GitHub reserves GITHUB_* for its own variables. Only the runtime uses that prefix.
function value(name) {
  return env[name.startsWith('GITHUB_') ? 'MATRIX_' + name : name] || '';
}

function pin(name) {
  const version = value(name + '_VERSION');
  if (!/^[1-9][0-9]{0,9}$/.test(version)) fail(name + '_VERSION');
  secrets.push(name + '=' + name.toLowerCase().replaceAll('_', '-') + ':' + version);
}

function callback(prefix, path) {
  const app = value('MATRIX_APP_URL');
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/?$/.test(app) || !URL.canParse(app)) fail('MATRIX_APP_URL');
  plain.push(prefix + '_OAUTH_CALLBACK_URL=' + new URL(app).origin + '/api/integrations/' + path + '/oauth/callback');
}

function client(prefix, pattern) {
  const name = prefix + '_OAUTH_CLIENT_ID';
  const id = value(name);
  if (!id && !value(prefix + '_OAUTH_CLIENT_SECRET_VERSION')) return false;
  if (id.length > 512 || !pattern.test(id)) fail(name);
  plain.push(name + '=' + id);
  pin(prefix + '_OAUTH_CLIENT_SECRET');
  return true;
}

// Google revokes at the project level. Reject collisions before deploying a new revision.
const projects = new Set();
const gmail = value('GMAIL_OAUTH_CLIENT_ID');
if (gmail) projects.add(gmail.split('-', 1)[0]);
let hasWorkspace = false;
for (const service of workspace) {
  const prefix = 'GOOGLE_' + service;
  if (!client(prefix, /^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/)) continue;
  const project = value(prefix + '_OAUTH_CLIENT_ID').split('-', 1)[0];
  if (projects.has(project)) fail(prefix + '_OAUTH_CLIENT_ID');
  projects.add(project);
  hasWorkspace = true;
}
if (hasWorkspace) {
  callback('GOOGLE_WORKSPACE', 'google-workspace');
  pin('GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY');
} else if (value('GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY_VERSION')) fail('GOOGLE_WORKSPACE');

for (const [prefix, path, pattern] of [
  ['LINEAR', 'linear', /^[A-Za-z0-9_-]+$/],
  ['SLACK_CONNECT', 'slack', /^\d{1,32}\.\d{1,32}$/],
  ['GITHUB_CONNECT', 'github', /^[A-Za-z0-9_-]{1,128}$/],
  ['DISCORD_CONNECT', 'discord', /^[1-9]\d{0,19}$/],
]) {
  const credential = prefix + '_CREDENTIAL_ENCRYPTION_KEY';
  if (!client(prefix, pattern)) {
    if (value(credential + '_VERSION') || (path === 'discord' && value('DISCORD_CONNECT_BOT_TOKEN_VERSION'))) fail(prefix);
    continue;
  }
  callback(prefix, path);
  pin(credential);
  if (path === 'discord') pin('DISCORD_CONNECT_BOT_TOKEN');
}

if (mode === 'env-bindings') process.stdout.write(plain.map(binding => '|' + binding).join(''));
else if (mode === 'secret-bindings') process.stdout.write(secrets.map(binding => ',' + binding).join(''));
else if (mode !== 'validate') fail('mode');
