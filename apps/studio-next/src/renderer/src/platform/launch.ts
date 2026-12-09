/**
 * Launch parameters from the URL, used by captures and deep links:
 *   ?theme=light|dark    force the appearance (otherwise the gateway theme setting)
 *   ?rail=<featureId>    open on a rail destination
 *   ?panel=<panelId>     open a right panel
 *   ?fixture=<name>      dev builds only: render a named design fixture instead of live data
 *                        (e.g. "figma" = the 3b.13 / 3b.1 sample computers and sessions)
 */
const params = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
const SAFE = /^[a-z0-9-]{1,40}$/;
const read = (name: string) => {
  const value = params.get(name);
  return value && SAFE.test(value) ? value : undefined;
};

const theme = read("theme");
export const launchParams = {
  theme: theme === "light" || theme === "dark" ? theme : undefined,
  rail: read("rail"),
  panel: read("panel"),
  fixture: import.meta.env.DEV ? read("fixture") : undefined,
} as const;

/** True when the named design fixture is active (dev builds only). */
export function fixtureActive(name: string): boolean {
  return launchParams.fixture === name;
}
