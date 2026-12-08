import { useMemo, useState } from "react";
import { createMessagingClient, MessagingOverviewList, MessagingRequestError, SlackStorageNotice, useMessagingV2, WhatsAppSettingsPanel, type MessagingTransport } from "@matrix-os/ui";
import { AppError } from "../../../../../shared/app-error";
import { createDesktopFeatureFlagSource } from "../../support/desktop-feature-flags";
import { WHATSAPP_SETTINGS_PATH } from "@matrix-os/contracts";
import { useConnection } from "../../../stores/connection";
import { invoke } from "../../../lib/operator";
import { useDesktopCollaborationApi } from "../../collaboration/DesktopCollaborationOrganization";
export default function MessagingSection() {
  const api = useConnection((s) => s.api);
  // Messaging connections and Slack settings use the account's platform routes.
  const platformApi = useMemo(() => api?.forRuntime("primary") ?? null, [api]);
  const userId = useConnection((s) => s.userId);
  const generation = useConnection((s) => s.authGeneration);
  const platformOrigin = useConnection((s) => s.platformHost) || null;
  const scope = JSON.stringify([userId, generation, platformOrigin]);
  const allowDevelopmentOrigin = import.meta.env.DEV;
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const messagingV2 = useMessagingV2(flagSource);
  const collaboration = useDesktopCollaborationApi(platformOrigin ?? "", Boolean(messagingV2 && userId), scope);
  const messagingClient = useMemo(() => createMessagingClient(desktopMessagingTransport(platformApi)), [platformApi]);
  const open = async (url: string) => {
    await invoke("shell:open-external", { url });
  };
  return (
    <>
      <h2 className="text-xl font-semibold">Messaging</h2>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        Your own Matrix, in the apps you already use.
      </p>
      {messagingV2 === null ? <p className="text-sm">Checking connection…</p> : messagingV2 ? (
        <>
          <MessagingOverviewList key={scope} client={messagingClient} collaboration={collaboration} onOpen={(url) => { void open(url); }} />
          <SlackStorageNotice />
        </>
      ) : (
        <WhatsAppSettingsPanel
          platformOrigin={platformOrigin}
          allowDevelopmentOrigin={allowDevelopmentOrigin}
          key={String(Boolean(api))}
          scope={scope}
          load={async () => {
            if (!platformApi) throw new Error("Connection unavailable");
            return platformApi.get(WHATSAPP_SETTINGS_PATH, { maxBytes: 4096 });
          }}
          onOpen={open}
        />
      )}
    </>
  );
}

/** Maps the signed-in desktop API client onto the messaging transport; HTTP status codes survive as MessagingRequestError. */
function desktopMessagingTransport(api: ReturnType<typeof useConnection.getState>["api"]): MessagingTransport {
  const call = async (run: () => Promise<unknown>) => {
    if (!api) throw new MessagingRequestError(503);
    try { return await run(); } catch (error: unknown) {
      if (error instanceof AppError && typeof error.httpStatus === "number") throw new MessagingRequestError(error.httpStatus);
      throw error;
    }
  };
  return {
    get: (path) => call(() => api!.get(path, { maxBytes: 64 * 1024 })),
    put: (path, body) => call(() => api!.put(path, body, { maxBytes: 64 * 1024 })),
    post: (path, body) => call(() => api!.post(path, body, { maxBytes: 64 * 1024 })),
    delete: async (path) => { await call(() => api!.delete(path)); },
  };
}
