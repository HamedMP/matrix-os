import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { SecurityCheckIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { APP_OS_SCOPES, type AppOsGrantList, type AppOsScope } from "@matrix-os/contracts/app-os";
import { Button } from "../Button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../Card.js";
import type { AppGrantsClient } from "./client.js";
import { broaderPermissionCopy } from "./copy.js";

const muted: CSSProperties = { margin: 0, fontSize: "0.8125rem", lineHeight: 1.5, color: "var(--matrix-muted-fg)" };
const stack: CSSProperties = { display: "flex", flexDirection: "column", gap: "12px" };
const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" };

/** The powers each app holds, with a way to take each one back. */
export function AppPermissionsPanel({ client }: { client: Pick<AppGrantsClient, "list" | "revoke" | "onGranted"> }) {
  const [apps, setApps] = useState<AppOsGrantList["apps"] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [revoking, setRevoking] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const [stillAllowed, setStillAllowed] = useState<string | null>(null);
  const listing = useRef(false);

  useEffect(() => {
    let current = true;
    listing.current = true;
    client.list().then(
      (list) => { if (current) { setApps(list.apps); setFailed(false); } },
      (error: unknown) => {
        console.warn("[app-os] permissions unavailable", error instanceof Error ? error.name : "UnknownError");
        if (current) setFailed(true);
      },
    ).finally(() => { if (current) listing.current = false; });
    return () => { current = false; };
  }, [client, attempt]);
  // The owner can answer an app's prompt while this is open.
  useEffect(() => client.onGranted(() => setAttempt((value) => value + 1)), [client]);

  const revoke = useCallback(({ app, name, scopes: held }: AppOsGrantList["apps"][number], scope: AppOsScope) => {
    setRevoking(true);
    setRevokeFailed(false);
    setStillAllowed(null);
    client.revoke({ app, scope }).then(
      () => {
        setApps((current) => current?.flatMap((entry) => {
          if (entry.app !== app) return [entry];
          const scopes = entry.scopes.filter((other) => other !== scope);
          return scopes.length > 0 ? [{ ...entry, scopes }] : [];
        }) ?? null);
        setStillAllowed(broaderPermissionCopy({ name, scope, held }));
        // A list that was on its way may still have the revoked row.
        if (listing.current) setAttempt((value) => value + 1);
      },
      (error: unknown) => {
        console.warn("[app-os] revoke failed", error instanceof Error ? error.name : "UnknownError");
        setRevokeFailed(true);
      },
    ).finally(() => setRevoking(false));
  }, [client]);

  return (
    <section aria-label="App permissions" style={stack}>
      <p style={muted}>Apps you allowed to do sensitive things. After you revoke a permission, the app has to ask again.</p>
      {failed ? (
        <Card><CardContent style={{ ...stack, alignItems: "flex-start" }}>
          <p role="alert" style={{ margin: 0, fontSize: "0.875rem" }}>App permissions could not be loaded.</p>
          <Button variant="secondary" size="sm" onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>Try again</Button>
        </CardContent></Card>
      ) : apps === null ? (
        <p role="status" style={muted}>Loading app permissions…</p>
      ) : apps.length === 0 ? (
        <Card><CardContent style={{ ...stack, alignItems: "center", textAlign: "center", padding: "28px 16px" }}>
          <HugeiconsIcon icon={SecurityCheckIcon} size={28} strokeWidth={1.4} aria-hidden />
          <p style={{ margin: 0, fontSize: "0.875rem", fontWeight: 600 }}>No apps have permissions yet</p>
          <p style={muted}>When an app you built asks for a sensitive power and you allow it, it appears here.</p>
        </CardContent></Card>
      ) : apps.map((entry) => {
        const { name } = entry;
        return (
          <Card key={entry.app}>
            <CardHeader><CardTitle style={{ fontSize: "0.9375rem", overflowWrap: "anywhere" }}>{name}</CardTitle></CardHeader>
            <CardContent>
              <ul style={{ ...stack, listStyle: "none", margin: 0, padding: 0 }}>
                {entry.scopes.map((scope) => (
                  <li key={scope} style={row}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ margin: 0, fontSize: "0.875rem", fontWeight: 600 }}>{APP_OS_SCOPES[scope].title}</p>
                      <p style={muted}>{APP_OS_SCOPES[scope].warning}</p>
                    </div>
                    <Button variant="secondary" size="sm" disabled={revoking}
                      aria-label={`Revoke ${APP_OS_SCOPES[scope].title} for ${name}`} onClick={() => revoke(entry, scope)}>Revoke</Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
      <p aria-live="polite" style={muted}>{stillAllowed}</p>
      <p role="alert" style={{ ...muted, minHeight: "1.25rem", color: "var(--matrix-destructive)" }}>
        {revokeFailed ? "The permission could not be revoked. Try again." : ""}
      </p>
    </section>
  );
}
