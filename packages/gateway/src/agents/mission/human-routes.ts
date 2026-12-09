import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  JobComputerCreateRequestSchema, MissionId, MoveRequestSchema, PermissionRuleCreateRequestSchema, ReclaimRequestSchema,
} from "@matrix-os/contracts/agents-mission";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "../routes/context.js";
import type { MissionServices } from "./operations.js";

const MAX_BODY = 16 * 1024;

/** Every act a person must make: it starts work elsewhere, spends money, deletes files or approves a prompt. */
const planApproval = z.strictObject({
  goalId: MissionId, revision: z.number().int().nonnegative(), tokenCap: z.number().int().min(0).max(1_000_000_000),
  costMinor: z.number().int().min(0).max(1_000_000_000),
});

function conductor(s: MissionServices) {
  if (!s.conductor) throw new AgentsError("unavailable");
  return s.conductor;
}

const HUMAN_ACTS = {
  "goals/approve-plan": {
    schema: planApproval,
    run: (s: MissionServices, input: z.output<typeof planApproval>) =>
      conductor(s).approve(s.ownerId, input.goalId, input.revision, input.tokenCap, input.costMinor),
  },
  "conductor/pause-all": {
    schema: z.strictObject({ paused: z.boolean() }),
    run: (s: MissionServices, input: { paused: boolean }) => conductor(s).pauseAll(s.ownerId, input.paused),
  },
  "moves/start": { schema: MoveRequestSchema, run: (s: MissionServices, input: z.infer<typeof MoveRequestSchema>) => s.board.startMoves(s.ownerId, input).then((moves) => ({ moves })) },
  "rules/create": { schema: PermissionRuleCreateRequestSchema, run: (s: MissionServices, input: z.infer<typeof PermissionRuleCreateRequestSchema>) => s.rules.create(s.ownerId, input, "studio") },
  "activity/decide": {
    schema: z.strictObject({ approvalId: z.string().uuid(), decision: z.enum(["allow_once", "allow_session", "deny"]) }),
    run: (s: MissionServices, input: { approvalId: string; decision: "allow_once" | "allow_session" | "deny" }) => s.pages.decide(s.ownerId, input.approvalId, input.decision),
  },
  "heavy-queue/start-anyway": { schema: z.strictObject({ id: MissionId }), run: (s: MissionServices, input: { id: string }) => s.board.startAnyway(s.ownerId, input.id) },
  "heavy-queue/run-elsewhere": { schema: z.strictObject({ id: MissionId }), run: (s: MissionServices, input: { id: string }) => s.board.runElsewhere(s.ownerId, input.id) },
  "capacity/reclaim": { schema: ReclaimRequestSchema, run: (s: MissionServices, input: z.infer<typeof ReclaimRequestSchema>) => s.board.reclaim(s.ownerId, input) },
  "capacity/job-computers": { schema: JobComputerCreateRequestSchema, run: (s: MissionServices, input: z.infer<typeof JobComputerCreateRequestSchema>) => s.board.createJobComputer(s.ownerId, input) },
  "capacity/resume-archive": {
    schema: z.strictObject({ jobComputerId: MissionId, computerId: z.string().min(1).max(128), clientRequestId: z.string().uuid() }),
    run: (s: MissionServices, input: { jobComputerId: string; computerId: string; clientRequestId: string }) => s.board.resumeArchive(s.ownerId, input),
  },
} as const;

export type MissionHumanAct = keyof typeof HUMAN_ACTS;
export const MISSION_HUMAN_ACTS = Object.keys(HUMAN_ACTS) as MissionHumanAct[];

/**
 * `/api/agents/mission/<act>`: the human-only mission acts (APR-6). They live on the agents routes, not the App OS
 * path, because only here the request carries the browser proof `isHuman` checks: CLI device-flow credentials, agent
 * bearers and this machine's terminal token are refused. Order: body limit, gate and owner, mission flag, person,
 * schema, service.
 */
export function createMissionHumanRoutes(deps: {
  context: Pick<AgentsRouteContext, "authorize" | "isHuman">;
  services: () => Promise<MissionServices | null>;
  missionEnabled: () => Promise<boolean>;
}): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: "payload_too_large" }, 413) });

  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }

  for (const act of MISSION_HUMAN_ACTS) {
    app.post(`/mission/${act}`, limit, async (c) => {
      try {
        await deps.context.authorize(c);
        if (!await deps.missionEnabled()) throw new AgentsError("unavailable");
        if (!deps.context.isHuman(c)) throw new AgentsError("forbidden");
        const { schema, run } = HUMAN_ACTS[act] as { schema: z.ZodType; run: (s: MissionServices, input: unknown) => Promise<unknown> };
        const input = schema.safeParse(await body(c));
        if (!input.success) throw new AgentsError("invalid_request");
        const services = await deps.services();
        if (!services) throw new AgentsError("unavailable");
        return c.json({ result: await run(services, input.data) });
      } catch (error: unknown) {
        return agentsErrorResponse(c, error, `mission ${act}`);
      }
    });
  }
  return app;
}
