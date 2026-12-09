import type { RabbitLook, RabbitSummary } from "@matrix-os/contracts/rabbits";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the rabbits drawn in Figma R.1 `3154:115928`,
 * for pixel comparison. Live data always comes from `/api/rabbits`.
 */
const at = "2026-12-07T09:00:00.000Z";
const meter = (value: number | null) => ({ value, blocking: false, asOf: at });

function rabbit(input: {
  id: string; name: string; career: string; home: string; kind?: "matrix" | "local" | "ssh"; state: RabbitSummary["status"]["state"];
  cents: number; needs: number; look: RabbitLook; scope?: "personal" | "org"; matrix?: boolean;
}): RabbitSummary {
  return {
    rabbitId: input.id,
    handle: input.id.replace("bot_", "").replaceAll("_", "-"),
    name: input.name,
    career: input.career,
    role: null,
    workIdentity: null,
    employee: false,
    isMatrixRabbit: input.matrix ?? false,
    scope: input.scope ?? "personal",
    look: input.look,
    status: { state: input.state, asOf: at },
    home: { computerId: null, label: input.home, kind: input.kind ?? "matrix", dedicated: false },
    today: { kind: "usd", microUsd: input.cents * 10_000, day: "2026-12-07" },
    needs: { information: meter(input.needs), permissions: meter(100), budget: meter(null), access: meter(null) },
    revision: 1,
    createdAt: at,
    updatedAt: at,
  };
}

export const FIGMA_RABBITS: RabbitSummary[] = [
  rabbit({ id: "bot_matrixrabbit", name: "The rabbit", career: "Your assistant", home: "Main computer", state: "working", cents: 40, needs: 90, matrix: true, look: { colour: "cream", ears: "up", eyes: "pill", accessory: "bow_tie" } }),
  rabbit({ id: "bot_pixel", name: "Pixel", career: "Frontend engineer", home: "This Mac", kind: "local", state: "working", cents: 120, needs: 70, look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" } }),
  rabbit({ id: "bot_medic", name: "Medic", career: "Keeps CI green", home: "build-server", kind: "ssh", state: "needs_you", cents: 210, needs: 20, look: { colour: "tangerine", ears: "up", eyes: "pill", accessory: "none" } }),
  rabbit({ id: "bot_scout", name: "Scout", career: "Researcher", home: "Main computer", state: "idle", cents: 30, needs: 80, look: { colour: "coral", ears: "up", eyes: "pill", accessory: "beret" } }),
  rabbit({ id: "bot_quill", name: "Quill", career: "Release notes writer", home: "Main computer", state: "paused", cents: 0, needs: 60, look: { colour: "gold", ears: "up", eyes: "round_glasses", accessory: "none" } }),
  rabbit({ id: "bot_ledger", name: "Ledger", career: "Invoice matcher", home: "acme-ops", state: "working", cents: 90, needs: 85, scope: "org", look: { colour: "leaf", ears: "up", eyes: "pill", accessory: "none" } }),
  rabbit({ id: "bot_concierge", name: "Concierge", career: "Support replies", home: "kiki-staging", state: "offline", cents: 20, needs: 50, scope: "org", look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" } }),
];
