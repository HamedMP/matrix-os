#!/usr/bin/env node
// Fails when the bundled nginx or its OpenSSL has a newer patch release (ENG-694).
// We own security updates for that binary: bump scripts/host-nginx-pins.json and
// release a host bundle.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const NGINX_PAGE = "https://nginx.org/en/download.html";
const OPENSSL_TAGS = "https://api.github.com/repos/openssl/openssl/git/matching-refs/tags/openssl-";

const series = (version) => version.split(".").slice(0, 2).join(".");
const patch = (version) => Number(version.split(".")[2]);
const newest = (versions) => versions.reduce((best, version) => (patch(version) > patch(best) ? version : best));

/** Problems, one line each. An unreadable upstream answer throws: silence must never mean up to date. */
export function outdatedPins(pins, nginxPage, opensslRefs) {
  const problems = [];
  const stable = /Stable version[\s\S]*?nginx-(\d+\.\d+\.\d+)\.tar\.gz/.exec(nginxPage)?.[1];
  if (!stable) throw new Error("nginx.org did not list a stable version");
  if (series(stable) !== series(pins.nginx.version)) problems.push(`nginx ${pins.nginx.version} is not the stable series; stable is ${stable}`);
  else if (patch(stable) > patch(pins.nginx.version)) problems.push(`nginx ${pins.nginx.version} is outdated; ${stable} is available`);
  const releases = opensslRefs.map(({ ref }) => /^refs\/tags\/openssl-(\d+\.\d+\.\d+)$/.exec(ref)?.[1])
    .filter((version) => version && series(version) === series(pins.openssl.version));
  if (releases.length === 0) throw new Error("GitHub did not list OpenSSL releases");
  const openssl = newest(releases);
  if (patch(openssl) > patch(pins.openssl.version)) problems.push(`OpenSSL ${pins.openssl.version} is outdated; ${openssl} is available`);
  return problems;
}

async function get(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pins = JSON.parse(await readFile(new URL("./host-nginx-pins.json", import.meta.url), "utf8"));
  const token = process.env.GITHUB_TOKEN;
  const [page, refs] = await Promise.all([
    get(NGINX_PAGE).then((response) => response.text()),
    get(`${OPENSSL_TAGS}${series(pins.openssl.version)}.`, token ? { authorization: `Bearer ${token}` } : {}).then((response) => response.json()),
  ]);
  const problems = outdatedPins(pins, page, refs);
  for (const problem of problems) console.error(`::error file=scripts/host-nginx-pins.json::${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`nginx ${pins.nginx.version} and OpenSSL ${pins.openssl.version} are current`);
}
