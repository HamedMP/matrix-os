"use client";

import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ApiToken, CreateApiTokenRequest, ExternalAction } from "@matrix-os/contracts/public-api";
import { ActivityLog, ConnectAgentSection } from "@matrix-os/ui/connect-agent";
import { getShellMatrixClient } from "@/lib/matrix-client";

const message = (err: unknown) => clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown");

/** Settings → Connect your agent on Web (spec 2773 K1-K3), behind `studio_v2_api`. */
export function ConnectAgentSettingsSection() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [computers, setComputers] = useState<{ slot: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [activity, setActivity] = useState<ExternalAction[] | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  useEffect(() => { setOrigin(window.location.origin); }, []);

  /** `isActive` stops a reply that arrives after unmount from setting state. */
  const loadActivity = useCallback((tokenId: string | null, before: string | null, isActive: () => boolean = () => true): Promise<void> =>
    getShellMatrixClient().tokens.activity({ ...(tokenId ? { tokenId } : {}), ...(before ? { before } : {}) }).then(
      (page) => {
        if (!isActive()) return;
        setActivity((current) => before && current ? [...current, ...page.items] : page.items);
        setNextBefore(page.nextBefore);
        setActivityError(null);
      },
      (err: unknown) => { if (isActive()) setActivityError(`This computer: ${message(err)}`); },
    ), []);

  const load = useCallback((isActive: () => boolean = () => true): Promise<void> => {
    const client = getShellMatrixClient();
    setNow(Date.now());
    return client.tokens.list().then(
      (items) => { if (!isActive()) return; setTokens(items); setError(null); setOffline(false); },
      (err: unknown) => {
        if (!isActive()) return;
        setError(message(err));
        setOffline(isMatrixClientError(err) && (err.code === "offline" || err.code === "timeout"));
      },
    );
  }, []);

  useEffect(() => {
    let active = true;
    const isActive = () => active;
    void load(isActive);
    void loadActivity(null, null, isActive);
    getShellMatrixClient().computers.list({}).then(
      (page) => { if (active) setComputers(page.items.map((item) => ({ slot: item.runtimeSlot, label: item.label }))); },
      (err: unknown) => console.warn("[connect-agent] computers unavailable", isMatrixClientError(err) ? err.code : "unknown"),
    );
    return () => { active = false; };
  }, [load, loadActivity]);

  const onCreate = useCallback((request: CreateApiTokenRequest) => getShellMatrixClient().tokens.create(request).then(
    (created) => load().then(() => created),
    (err: unknown) => Promise.reject(new Error(message(err))),
  ), [load]);
  const onRevoke = useCallback((id: string) => getShellMatrixClient().tokens.revoke(id).then(
    () => load(),
    (err: unknown) => Promise.reject(new Error(message(err))),
  ), [load]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h2 className="text-lg font-semibold">Connect your agent</h2>
      <ConnectAgentSection tokens={tokens} loading={tokens === null && !error} error={error} offline={offline} now={now}
        platformUrl={origin} computers={computers} onCreate={onCreate} onRevoke={onRevoke}
        onOpenApi={() => window.open("/api/v1/openapi.json", "_blank", "noopener,noreferrer")}
        activity={<ActivityLog items={activity} loading={activity === null && !activityError} error={activityError} tokens={tokens ?? []}
          filterTokenId={filter} onFilter={(tokenId) => { setFilter(tokenId); void loadActivity(tokenId, null); }}
          {...(nextBefore ? { onLoadMore: () => { void loadActivity(filter, nextBefore); } } : {})}
          onRevokeToken={(id) => { void onRevoke(id).catch((err: unknown) => setActivityError(message(err))); }}
          computerLabel={(slot) => computers.find((c) => c.slot === slot)?.label ?? slot} />} />
    </div>
  );
}
