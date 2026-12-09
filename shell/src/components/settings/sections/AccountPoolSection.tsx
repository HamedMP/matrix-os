"use client";
import { useMemo } from "react";
import { AccountPoolCard, createAccountPoolClient } from "@matrix-os/ui/ai-accounts";
import { getGatewayUrl } from "@/lib/gateway";

/** The account pool card under Agents & providers on Web (spec 2792 LC-18, LC-25). */
export function AccountPoolSection() {
  const client = useMemo(() => {
    const base = getGatewayUrl();
    return createAccountPoolClient((path, init) => fetch(`${base}${path}`, { ...init, credentials: "include", cache: "no-store" }));
  }, []);
  return <div className="px-4 pb-6"><AccountPoolCard client={client} /></div>;
}
