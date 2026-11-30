"use client";

import { useEffect, useState } from "react";
import type { FactoryFileSummary } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "../client.js";
import { parseRoleMeta, type RoleMeta } from "../team-model.js";

/** Role cards show at most this many roles' details; more roles still list by name. */
const MAX_ROLE_DETAILS = 24;

/**
 * Description, harness and model per usable role, read once from each role
 * file while the hire flow is open. A failed read leaves that card with its
 * name and version only.
 */
export function useRoleMeta(client: ControlTowerClient, roles: readonly FactoryFileSummary[]): Readonly<Record<string, RoleMeta>> {
  const [meta, setMeta] = useState<Readonly<Record<string, RoleMeta>>>({});
  const key = roles.slice(0, MAX_ROLE_DETAILS).map((role) => `${role.id}@${role.version}`).join(",");
  useEffect(() => {
    let alive = true;
    const wanted = key ? key.split(",").map((entry) => entry.split("@")[0]!) : [];
    void Promise.all(wanted.map(async (id) => {
      try {
        const file = await client.getFile("role", id);
        return [id, parseRoleMeta(file.content)] as const;
      } catch (error: unknown) {
        console.warn("[control-tower] role details unavailable:", error instanceof Error ? error.name : typeof error);
        return null;
      }
    })).then((entries) => {
      if (!alive) return;
      setMeta(Object.fromEntries(entries.filter((entry): entry is readonly [string, RoleMeta] => entry !== null)));
    });
    return () => { alive = false; };
  }, [client, key]);
  return meta;
}
