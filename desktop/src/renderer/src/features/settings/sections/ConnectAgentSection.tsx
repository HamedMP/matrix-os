import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiTokenListSchema, CreateApiTokenResponseSchema, type ApiToken, type CreateApiTokenRequest } from "@matrix-os/contracts/public-api";
import { ActivityLog, ConnectAgentSection as ConnectAgent, useTokenActivity } from "@matrix-os/ui/connect-agent";
import { AppError } from "../../../../../shared/app-error";
import { useConnection } from "../../../stores/connection";
import { matrixClientFor } from "../../../lib/matrix-client";

const message = (err: unknown) => err instanceof AppError ? err.message : "Something went wrong";

/** Settings → Connect your agent on Electron Desktop: the same component as Web (spec 2773 K1-K3). */
export default function ConnectAgentSection() {
  const api = useConnection((state) => state.api);
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [computers, setComputers] = useState<{ slot: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // This computer's and the platform's token calls in one list (shared with Web).
  const activity = useTokenActivity(useMemo(() => (api ? matrixClientFor(api).tokens : null), [api]));
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const load = useCallback((): Promise<void> => {
    if (!api) return Promise.resolve();
    setNow(Date.now());
    return api.get<unknown>("/api/tokens").then(
      (body) => {
        const parsed = ApiTokenListSchema.safeParse(body);
        if (parsed.success) { setTokens(parsed.data.items); setError(null); } else setError("Something went wrong");
      },
      (err: unknown) => setError(message(err)),
    );
  }, [api]);

  useEffect(() => {
    void load();
    if (api) {
      matrixClientFor(api).computers.list({}).then(
        (page) => setComputers(page.items.map((item) => ({ slot: item.runtimeSlot, label: item.label }))),
        (err: unknown) => console.warn("[connect-agent] computers unavailable", err instanceof Error ? err.name : "unknown"),
      );
    }
  }, [api, load]);

  const onCreate = useCallback((request: CreateApiTokenRequest) => {
    if (!api) return Promise.reject(new Error("Can't reach this computer"));
    return api.post<unknown>("/api/tokens", request).then((body) => {
      const parsed = CreateApiTokenResponseSchema.safeParse(body);
      if (!parsed.success) throw new Error("Something went wrong");
      return load().then(() => parsed.data);
    }, (err: unknown) => Promise.reject(new Error(message(err))));
  }, [api, load]);

  const onRevoke = useCallback((id: string) => {
    if (!api) return Promise.reject(new Error("Can't reach this computer"));
    return api.delete<unknown>(`/api/tokens/${encodeURIComponent(id)}`).then(() => load(), (err: unknown) => Promise.reject(new Error(message(err))));
  }, [api, load]);

  return (
    <ConnectAgent tokens={tokens} loading={tokens === null && !error} error={error} offline={!api} now={now}
      platformUrl={api?.baseUrl ?? ""} computers={computers} onCreate={onCreate} onRevoke={onRevoke}
      activity={<ActivityLog items={activity.items} loading={activity.loading} error={revokeError ?? activity.error} tokens={tokens ?? []}
        filterTokenId={activity.filter} onFilter={activity.setFilter}
        {...(activity.hasMore ? { onLoadMore: () => { void activity.loadMore(); } } : {})} capped={activity.capped}
        onRevokeToken={(id) => { setRevokeError(null); void onRevoke(id).catch((err: unknown) => setRevokeError(message(err))); }}
        computerLabel={(slot) => computers.find((c) => c.slot === slot)?.label ?? slot} />} />
  );
}
