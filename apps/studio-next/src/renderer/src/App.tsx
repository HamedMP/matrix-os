import { ClientProvider } from "@/platform/client";
import { Shell } from "@/shell/Shell";

export function App() {
  return (
    <ClientProvider>
      <Shell />
    </ClientProvider>
  );
}
