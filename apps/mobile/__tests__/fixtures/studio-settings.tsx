import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ComponentType, ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

export function renderSettings(children: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>,
  );
}

// Missing routes render an empty screen during the red run so Jest reports
// the missing user-visible behavior instead of stopping at module resolution.
export function settingsRoute(name: string): ComponentType {
  const route = `../../app/(studio)/(tabs)/more/settings/${name}`;
  return existsSync(join(__dirname, `${route}.tsx`))
    ? jest.requireActual<{ default: ComponentType }>(route).default
    : () => null;
}

export const freeComputer = {
  id: "alice:free",
  label: "Free cloud computer",
  kind: "customer",
  state: "asleep",
  plan: "free",
};
