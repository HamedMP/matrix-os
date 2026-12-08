// Inputs are the public bot username and local Secret Manager references from the deployment environment.
import { readFileSync } from 'node:fs';

const usernameKey = 'TELEGRAM_BOT_USERNAME';
const username = process.env[usernameKey] || '';
const names = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_WEBHOOK_PATH_SECRET'];
const refs = new Map(names.map(name => [name, process.env[name + '_REF'] || '']));
const configured = Boolean(username || [...refs.values()].some(Boolean));

if (configured) {
  if (!/^@?[A-Za-z][A-Za-z0-9_]{3,30}bot$/i.test(username)) throw new Error('Invalid or missing TELEGRAM_BOT_USERNAME');
  for (const [name, ref] of refs) {
    if (!/^[A-Za-z0-9_-]{1,255}:(?:latest|[1-9][0-9]*)$/.test(ref)) {
      throw new Error('Expected a Secret Manager name and version for ' + name);
    }
  }
}

switch (process.argv[2]) {
  case 'env-bindings':
    if (configured) process.stdout.write('|' + usernameKey + '=' + username);
    break;
  case 'secret-bindings':
    if (configured) {
      for (const [name, ref] of refs) process.stdout.write(',' + name + '=' + ref);
    }
    break;
  case 'verify-revision': {
    const containers = JSON.parse(readFileSync(0, 'utf8')).spec?.containers;
    if (containers?.length !== 1 || !Array.isArray(containers[0].env)) throw new Error('Expected a single-container revision');
    for (const name of [usernameKey, ...names]) {
      const entries = containers[0].env.filter(entry => entry.name === name);
      if (entries.length !== Number(configured)) throw new Error('Unexpected revision entry count for ' + name);
      if (!configured) continue;
      const [entry] = entries;
      if (name === usernameKey) {
        if (entry.value !== username || entry.valueFrom) throw new Error('Incorrect revision bot username');
      } else {
        const ref = entry.valueFrom?.secretKeyRef;
        if (entry.value !== undefined || !ref || ref.name + ':' + ref.key !== refs.get(name)) {
          throw new Error('Incorrect revision secret reference for ' + name);
        }
      }
    }
    break;
  }
  default:
    throw new Error('Expected env-bindings, secret-bindings or verify-revision');
}
