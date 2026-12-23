import type { useNavigationContainerRef } from "expo-router";
import { StackActions } from "expo-router/react-navigation";

// The app's root stack, reached through the navigation container: from the
// root layout, or from a screen that may no longer be on screen when it acts.

export type RootNavigation = ReturnType<typeof useNavigationContainerRef>;

export interface RouteState {
  key?: string;
  index?: number;
  routes: { name: string; params?: object; state?: RouteState }[];
}

/** The app's own root stack: Expo Router keeps it under a `__root` route of its container. */
export function rootStack(navigation: RootNavigation): RouteState | undefined {
  const container = navigation.getRootState() as RouteState | undefined;
  return container?.routes.find((route) => route.name === "__root")?.state ?? container;
}

/** The startup gate, `app/index.tsx`: the root stack's screen before the shell. */
const GATE_ROUTE = "index";

/**
 * Shows the startup gate in place of everything the root stack has open: the
 * shell and any page above it, so going back cannot return to the computer.
 *
 * An href cannot do this from inside the shell. The chat screen answers at `/`
 * too, and Expo Router resolves `/` to the route in the groups already open,
 * so `router.replace("/")` there only shows the chat screen again.
 * `plans: "open"` opens the gate on the plans (Billing's See plans, 7.3b).
 */
export function showGateFromRoot(navigation: RootNavigation, params?: { plans: "open" }): void {
  const stack = rootStack(navigation);
  if (!stack?.key) {
    console.warn("[mobile] startup gate unavailable: no root stack yet");
    return;
  }
  // A reset would need the stack's whole state, so the stack is closed down
  // to its first screen, the shell, which the gate then replaces.
  if ((stack.index ?? stack.routes.length - 1) > 0) {
    navigation.dispatch({ ...StackActions.popToTop(), target: stack.key });
  }
  navigation.dispatch({ ...StackActions.replace(GATE_ROUTE, params), target: stack.key });
}
