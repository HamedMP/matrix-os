import { INTEGRATIONS_UNAVAILABLE_NOTICE, PREVIEW_INTEGRATIONS_UNAVAILABLE_NOTICE } from "./integrations-helpers";
import type { IntegrationsData } from "./use-integrations-data";

export function IntegrationConnectionStatus({ loading, error, appsUnavailable }: Pick<IntegrationsData, "loading" | "error" | "appsUnavailable">) {
  if (loading) return <p role="status" className="text-sm text-muted-foreground">Loading...</p>;
  return (
    <>
      {error ? (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
          {error}
        </div>
      ) : null}
      {appsUnavailable ? (
        <p role="status" className="rounded-lg border border-border/60 px-4 py-3 text-sm text-muted-foreground">
          {appsUnavailable === "preview" ? PREVIEW_INTEGRATIONS_UNAVAILABLE_NOTICE : INTEGRATIONS_UNAVAILABLE_NOTICE}
        </p>
      ) : null}
    </>
  );
}
