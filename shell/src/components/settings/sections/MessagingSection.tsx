"use client";
import { createFetchMessagingTransport, createMessagingClient, MessagingOverviewList, SlackStorageNotice, useMessagingV2, WhatsAppSettingsPanel } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { useAuth } from "@clerk/nextjs";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { WHATSAPP_SETTINGS_PATH } from "@matrix-os/contracts";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
const subscribeRuntime = () => () => {};
const serverRuntime = () => null;
const platformOrigin = process.env.NEXT_PUBLIC_MATRIX_APP_URL;
const allowDevelopmentOrigin = process.env.NODE_ENV === "development";
export function MessagingSection() {
  const selfHosted = useSyncExternalStore(subscribeRuntime, isSelfHostedRuntime, serverRuntime);
  if (selfHosted === null) return <MessagingContent><p>Checking connection…</p></MessagingContent>;
  return selfHosted ? (
    <MessagingContent>
      <p>
        WhatsApp connection settings are available in your hosted Matrix
        account.
      </p>
    </MessagingContent>
  ) : (
    <ManagedMessaging />
  );
}
function MessagingContent({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-2xl p-5 sm:p-8">
      <h2 className="hidden text-xl font-semibold md:block">Messaging</h2>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        Your own Matrix, in the apps you already use.
      </p>
      {children}
    </div>
  );
}
function ManagedMessaging() {
  const { userId, sessionId, getToken } = useAuth();
  const [flagSource] = useState(getShellFeatureFlagSource);
  const messagingV2 = useMessagingV2(flagSource);
  const origin = useBrowserOrigin();
  const scope = JSON.stringify([userId, sessionId]);
  const collaboration = useShellCollaborationApi(origin, Boolean(messagingV2 && userId), scope);
  const messagingClient = useMemo(() => createMessagingClient(createFetchMessagingTransport(() => getToken())), [getToken]);
  return (
    <MessagingContent>
      {messagingV2 === null ? <p>Checking connection…</p> : messagingV2 ? (
        <>
          <MessagingOverviewList key={scope} client={messagingClient} collaboration={collaboration} />
          <SlackStorageNotice />
        </>
      ) : (
        <WhatsAppSettingsPanel
          platformOrigin={platformOrigin}
          allowDevelopmentOrigin={allowDevelopmentOrigin}
          scope={JSON.stringify([userId, sessionId])}
          load={async () => {
            if (!userId) throw new Error("Sign in required");
            const token = await getToken();
            if (!token) throw new Error("Sign in required");
            const res = await fetch(WHATSAPP_SETTINGS_PATH, {
              headers: { authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(10000),
              redirect: "error",
              cache: "no-store",
            });
            if (!res.ok) throw new Error("Connection unavailable");
            return res.json();
          }}
        />
      )}
    </MessagingContent>
  );
}
