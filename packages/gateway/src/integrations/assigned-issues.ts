import { z } from "zod/v4";
import type { ServiceAction } from "./types.js";

/**
 * Issues assigned to the connected user (spec 2797, Studio Tasks). One bounded page per call; open work
 * only. The GitHub feed also returns pull requests; callers drop items that carry `pull_request`.
 */
const LINEAR_PAGE_MAX = 50;
const GITHUB_PAGE_MAX = 50;
const cursor = z.string().min(1).max(2048).regex(/^[^\s\x00-\x1f\x7f]+$/);

export const LINEAR_ASSIGNED_ACTIONS: Record<string, ServiceAction> = {
  list_assigned_issues: {
    description: "List open (not completed or canceled) Linear issues assigned to the connected user; continue with pageInfo.endCursor",
    risk: "read",
    params: {
      first: { type: "number", minimum: 1, maximum: LINEAR_PAGE_MAX },
      after: { type: "string", minLength: 1, maxLength: 2048 },
    },
    paramsSchema: z.strictObject({ first: z.number().int().min(1).max(LINEAR_PAGE_MAX).optional(), after: cursor.optional() }),
    directApi: {
      method: "POST",
      url: "https://api.linear.app/graphql",
      mapBody: (p) => ({
        query: `
          query MatrixLinearAssignedIssues($first: Int!, $after: String) {
            viewer { assignedIssues(
              first: $first
              after: $after
              filter: { state: { type: { nin: ["completed", "canceled"] } } }
              orderBy: updatedAt
            ) {
              nodes { id identifier title url state { name type } team { key name } project { name } }
              pageInfo { hasNextPage endCursor }
            } }
          }
        `,
        variables: {
          first: typeof p.first === "number" ? p.first : LINEAR_PAGE_MAX,
          after: typeof p.after === "string" ? p.after : null,
        },
      }),
    },
  },
};

export const GITHUB_ASSIGNED_ACTIONS: Record<string, ServiceAction> = {
  list_assigned_issues: {
    description: "List open issues assigned to the connected user across repositories (drop items with pull_request)",
    risk: "read",
    params: {
      page: { type: "number", minimum: 1, maximum: 100 },
      per_page: { type: "number", minimum: 1, maximum: GITHUB_PAGE_MAX },
    },
    paramsSchema: z.strictObject({
      page: z.number().int().min(1).max(100).optional(),
      per_page: z.number().int().min(1).max(GITHUB_PAGE_MAX).optional(),
    }),
    directApi: {
      method: "GET",
      url: "https://api.github.com/issues",
      staticHeaders: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      mapParams: (p) => ({
        filter: "assigned",
        state: "open",
        sort: "updated",
        per_page: String(typeof p.per_page === "number" ? p.per_page : GITHUB_PAGE_MAX),
        page: String(typeof p.page === "number" ? p.page : 1),
      }),
    },
  },
};
