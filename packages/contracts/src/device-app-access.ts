/**
 * What an app signed in for a month may reach (spec 2803). The platform and the
 * gateway on the computer both check this one list, so they cannot drift apart.
 */
export const DEVICE_APP_CLIENT = "matrix-make";
export const DEVICE_APP_SCOPE = "computers-and-chats";
/** Set by the platform only, and only ever narrows a request that is already allowed. */
export const DEVICE_APP_SCOPE_HEADER = "x-matrix-app-scope";

const CHAT = "chat_[A-Za-z0-9_-]{1,120}";
const RUN = "run_[A-Za-z0-9_-]{1,128}";
const COMPUTER_ROUTES: readonly { method: string; path: RegExp }[] = [
  { method: "POST", path: /^\/api\/terminal\/run$/ },
  { method: "GET", path: /^\/api\/chat-navigation$/ },
  { method: "GET", path: /^\/api\/chats$/ },
  { method: "GET", path: /^\/api\/workspace\/projects$/ },
  { method: "GET", path: new RegExp(`^/api/chats/${CHAT}$`) },
  { method: "POST", path: new RegExp(`^/api/chats/${CHAT}/turns$`) },
  { method: "POST", path: new RegExp(`^/api/chats/${CHAT}/runs/${RUN}/cancel$`) },
];
const COMPUTER_SOCKETS: readonly RegExp[] = [/^\/ws\/forward$/];

/** `path` is the path on the computer itself, without `/vm/...` and without a query. */
export function deviceAppMayRequest(scope: string, method: string, path: string): boolean {
  return scope === DEVICE_APP_SCOPE
    && COMPUTER_ROUTES.some((route) => route.method === method && route.path.test(path));
}

export function deviceAppMayOpenSocket(scope: string, path: string): boolean {
  return scope === DEVICE_APP_SCOPE && COMPUTER_SOCKETS.some((route) => route.test(path));
}
