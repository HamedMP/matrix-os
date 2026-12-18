/**
 * What `useAuth()` from @clerk/clerk-expo returns, the way the real hook does:
 * a new `getToken` function on every call, each one calling `auth.getToken`.
 *
 * Clerk Expo wraps clerk-react's getter in a fresh arrow function on every
 * render. A mock that returns one fixed jest.fn hides hooks that list
 * `getToken` as a dependency and so run again after every render. With this,
 * that work shows up as extra calls. Use it inside a `jest.mock` factory:
 *
 *   jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerkAuth(mockAuth) }));
 */
export function mockClerkAuth<Auth extends { getToken: (...args: never[]) => unknown }>(auth: Auth): Auth {
  return { ...auth, getToken: (...args: Parameters<Auth["getToken"]>) => auth.getToken(...args) };
}
