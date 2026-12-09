import { z } from "zod/v4";

/** Shared Academy primitives (personal, org and workshop contracts all use these). */
export const AcademySlugSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const AcademyIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const SKILL_CATALOG_VERSION = 1;
export const SKILL_IDS = [
  "plan_mode", "subagents", "mcp_tools", "skills", "failure_recovery", "context", "tests_before_done", "permission_profiles",
  "session_reuse", "model_choice", "project_instructions", "clear_briefs", "multi_harness",
] as const;
export const SkillIdSchema = z.enum(SKILL_IDS);
export type SkillId = z.infer<typeof SkillIdSchema>;
