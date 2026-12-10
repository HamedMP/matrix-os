import { useCallback } from "react";
import { AccountPage } from "@matrix-os/ui/settings";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";

/** Electron Desktop · Settings · Account (spec 2792 LC-21, Figma 3g.15 and L13.1). */
export default function AccountStudioPage() {
  const handle = useConnection((state) => state.handle);
  const displayName = useConnection((state) => state.displayName);
  const imageUrl = useConnection((state) => state.imageUrl);
  const platformHost = useConnection((state) => state.platformHost);
  const signOut = useConnection((state) => state.signOut);
  const api = useConnection((state) => state.api);
  const manageUrl = platformHost.startsWith("https://") ? platformHost : "https://app.matrix-os.com";
  const loadReadiness = useCallback(async (signal: AbortSignal) => {
    if (!api) throw new Error("Sign-out readiness unavailable");
    return api.get("/api/account/sign-out-readiness", { signal, timeoutMs: 5_000, cache: "no-store" });
  }, [api]);
  const open = (url: string) => {
    void invoke("shell:open-external", { url }).catch((error: unknown) => {
      console.warn("[settings] account page could not be opened", error instanceof Error ? error.name : "UnknownError");
    });
  };
  return (
    <AccountPage
      identity={{ name: displayName ?? (handle ? `@${handle}` : "Your account"), avatarUrl: imageUrl ?? null }}
      deviceLabel="This computer"
      onManageAccount={() => open(manageUrl)}
      loadReadiness={loadReadiness}
      onSignOut={() => signOut()}
      onDeleteAccount={() => open(new URL("/account/delete", manageUrl).href)}
    />
  );
}
