"use client";
import { createFetchMessagingTransport, createMessagingClient, MessagingOverviewList, SlackStorageNotice, useMessagingV2, WhatsAppSettingsPanel } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { useAuth } from "@clerk/nextjs";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { WHATSAPP_SETTINGS_PATH } from "@matrix-os/contracts";
import { useMemo, useState, useSyncExternalStore } from "react";
const subscribeRuntime = () => () => {};
const serverRuntime = () => null;
const platformOrigin = process.env.NEXT_PUBLIC_MATRIX_APP_URL;
const allowDevelopmentOrigin = process.env.NODE_ENV === "development";
/** `studio`: Studio Settings (Figma 3g.3), where the breadcrumb names the page and the 720 column frames it. */
export function MessagingSection({ studio = false }: { studio?: boolean } = {}) {
  const selfHosted = useSyncExternalStore(subscribeRuntime, isSelfHostedRuntime, serverRuntime);
  if (selfHosted === null) return <MessagingContent studio={studio}><p>Checking connection…</p></MessagingContent>;
  return selfHosted ? (
    <MessagingContent studio={studio}>
      <p>
        WhatsApp connection settings are available in your hosted Matrix
        account.
      </p>
    </MessagingContent>
  ) : (
    <ManagedMessaging studio={studio} />
  );
}
function MessagingContent({ children, studio = false }: { children: React.ReactNode; studio?: boolean }) {
  if (studio) return <div>{children}</div>;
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
function ManagedMessaging({ studio }: { studio: boolean }) {
  const { userId, sessionId, getToken } = useAuth();
  const [flagSource] = useState(getShellFeatureFlagSource);
  const messagingV2 = useMessagingV2(flagSource);
  const messagingClient = useMemo(() => createMessagingClient(createFetchMessagingTransport(() => getToken())), [getToken]);
  return (
    <MessagingContent studio={studio}>
      {messagingV2 === null ? <p>Checking connection…</p> : messagingV2 ? (
        <>
          <MessagingOverviewList key={JSON.stringify([userId, sessionId])} client={messagingClient} />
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
