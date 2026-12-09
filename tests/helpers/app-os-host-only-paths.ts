/** Gateway routes only a host may call. App code never reaches them through `gatewayFetch`. */
export const APP_OS_HOST_ONLY_PATHS = ["/api/app-os/call", "/api/app-os", "/ws/app-os", "/api/app-grants", "/api/app-grants/term/terminal.control"];

/** Ways to write one path that a URL parser, a proxy or a router might treat as equal. */
export const pathSpellings = (path: string): string[] => [
  path, `${path}/`, `${path}?x=1`, `${path}#x`, path.toUpperCase(), path.replace("app-", "App-"), path.replace("app-", "app%2D"),
  path.replace("/app-", "%2Fapp-"), path.replace("/app-", "//app-"), path.replace("/app-", "/./app-"), path.replace("/app-", "\\app-"),
  `/${path}`, `/api/bridge/..${path}`, `/api/bridge/../..${path}`, `/api/bridge/%2e%2e/%2e%2e${path}`, `/api/bridge/.%2e/..${path}`,
  `/api/bridge/proxy/../../..${path}`, `/api/bridge\\..\\..${path}`, `/api/bridge/..\t/..${path}`, `https://app.matrix-os.test${path}`,
  `//bridge.invalid${path}`, `https://bridge.invalid${path}`, ` ${path}`,
];
