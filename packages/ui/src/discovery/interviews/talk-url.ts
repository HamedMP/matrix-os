/** The public interview URL (spec 2790 R6): `app.matrix-os.com/talk/<slug>`, never a per-org subdomain. */
export function publicTalkUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, "")}/talk/${slug}`;
}
