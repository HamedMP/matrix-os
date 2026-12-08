import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { ApiTokenListSchema, CreateApiTokenResponseSchema, type ApiToken, type CreateApiTokenRequest, type ExternalAction } from "@matrix-os/contracts/public-api";
import { ActivityLog, ConnectAgentSection as ConnectAgent } from "@matrix-os/ui/connect-agent";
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
  const [activity, setActivity] = useState<ExternalAction[] | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);

  const loadActivity = useCallback((tokenId: string | null, before: string | null): Promise<void> => {
    if (!api) return Promise.resolve();
    return matrixClientFor(api).tokens.activity({ ...(tokenId ? { tokenId } : {}), ...(before ? { before } : {}) }).then(
      (page) => {
        setActivity((current) => before && current ? [...current, ...page.items] : page.items);
        setNextBefore(page.nextBefore);
        setActivityError(null);
      },
      (err: unknown) => setActivityError(`This computer: ${clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")}`),
    );
  }, [api]);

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
    void loadActivity(null, null);
    if (api) {
      matrixClientFor(api).computers.list({}).then(
        (page) => setComputers(page.items.map((item) => ({ slot: item.runtimeSlot, label: item.label }))),
        (err: unknown) => console.warn("[connect-agent] computers unavailable", err instanceof Error ? err.name : "unknown"),
      );
    }
  }, [api, load, loadActivity]);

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
      activity={<ActivityLog items={activity} loading={activity === null && !activityError} error={activityError} tokens={tokens ?? []}
        filterTokenId={filter} onFilter={(tokenId) => { setFilter(tokenId); void loadActivity(tokenId, null); }}
        {...(nextBefore ? { onLoadMore: () => { void loadActivity(filter, nextBefore); } } : {})}
        onRevokeToken={(id) => { void onRevoke(id).catch((err: unknown) => setActivityError(message(err))); }}
        computerLabel={(slot) => computers.find((c) => c.slot === slot)?.label ?? slot} />} />
  );
}
