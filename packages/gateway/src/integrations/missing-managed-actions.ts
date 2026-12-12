import { z } from "zod/v4";
import type { ServiceAction, DirectApi } from "./types.js";
import { type CatalogField, text, integer, optional, strictFields, UUID, CURSOR, choice } from "./catalog-fields.js";

const object = (schema: z.ZodType, description?: string): CatalogField => ({ schema, param: { type: "object", required: true, ...(description ? { description } : {}) } });
function action(description: string, risk: "read" | "write", fields: Record<string, CatalogField>, directApi: DirectApi): ServiceAction {
  return { description, risk, params: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.param])), paramsSchema: strictFields(fields), directApi };
}
const id = integer(1, Number.MAX_SAFE_INTEGER);
const limit = optional(integer(1, 100));
const projectKey = text(32, /^[A-Z][A-Z0-9_]*$/);
const issueKey = text(64, /^[A-Z][A-Z0-9_]*-[1-9]\d*$/);
// Deliberately bounded ADF subset: plain paragraph/text documents, no links,
// embedded media, arbitrary JSON or extension nodes.
const document = object(z.strictObject({ type: z.literal("doc"), version: z.literal(1), content: z.array(z.strictObject({
  type: z.literal("paragraph"), content: z.array(z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(4096) })).min(1).max(20),
})).min(1).max(20) }).refine(value => Buffer.byteLength(JSON.stringify(value)) <= 32 * 1024), "Atlassian document: version 1, plain paragraphs and text only, at most 32 KiB");
const cloud = { cloudId: { ...UUID, param: { ...UUID.param, description: "Site ID from list_sites; verified against this connection before each action" } } };
const jiraBase = (p: Record<string, unknown>) => `https://api.atlassian.com/ex/jira/${encodeURIComponent(String(p.cloudId))}/rest/api/3`;
const fieldsQuery = "summary,status,issuetype,project,description,updated";

/** Contracts: Atlassian OAuth 3LO accessible-resources and Jira REST v3
 * project/search, search/jql, issue and issue/{issueIdOrKey}/comment.
 * https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/
 * Never use a caller-provided site URL; execution preflights cloudId first.
 */
export const JIRA_ACTIONS: Record<string, ServiceAction> = {
  list_sites: action("List Jira sites available to this exact connection", "read", {}, { method: "GET", url: "https://api.atlassian.com/oauth/token/accessible-resources" }),
  list_projects: action("List a page of Jira projects in an authorized site", "read", { ...cloud, maxResults: limit, startAt: optional(integer(0, 100_000)) }, {
    method: "GET", url: p => `${jiraBase(p)}/project/search`, mapParams: p => ({ maxResults: String(p.maxResults ?? 25), startAt: String(p.startAt ?? 0) }),
  }),
  search_issues: action("Search a page of Jira issues using enhanced JQL search", "read", { ...cloud, jql: text(4096), maxResults: limit, nextPageToken: CURSOR }, {
    method: "GET", url: p => `${jiraBase(p)}/search/jql`, mapParams: p => ({ jql: String(p.jql), maxResults: String(p.maxResults ?? 25), fields: fieldsQuery, ...(p.nextPageToken ? { nextPageToken: String(p.nextPageToken) } : {}) }),
  }),
  get_issue: action("Get a Jira issue in an authorized site", "read", { ...cloud, issueKey }, {
    method: "GET", url: p => `${jiraBase(p)}/issue/${encodeURIComponent(String(p.issueKey))}`, mapParams: () => ({ fields: fieldsQuery }),
  }),
  create_issue: action("Create a Jira issue in an authorized site", "write", { ...cloud, projectKey, issueType: text(100), summary: text(255), description: optional(document) }, {
    method: "POST", url: p => `${jiraBase(p)}/issue`, mapBody: p => ({ fields: { project: { key: p.projectKey }, issuetype: { name: p.issueType }, summary: p.summary, ...(p.description ? { description: p.description } : {}) } }),
  }),
  update_issue: action("Update a Jira issue's summary, plain-text description or labels", "write", { ...cloud, issueKey,
    fields: object(z.strictObject({ summary: z.string().min(1).max(255).optional(), description: document.schema.optional(), labels: z.array(z.string().min(1).max(100).regex(/^[A-Za-z0-9_.-]+$/)).max(20).optional() }).refine(value => Object.keys(value).length > 0)),
  }, { method: "PUT", url: p => `${jiraBase(p)}/issue/${encodeURIComponent(String(p.issueKey))}`, mapBody: p => ({ fields: p.fields }) }),
  add_comment: action("Add a plain-text Jira issue comment after approval", "write", { ...cloud, issueKey, body: document }, {
    method: "POST", url: p => `${jiraBase(p)}/issue/${encodeURIComponent(String(p.issueKey))}/comment`, mapBody: p => ({ body: p.body }),
  }),
};

/** Google Drive files.create multipart upload: UTF-8 strings only, at most
 * 8 KiB, no file-system path or remote fetch. Framing is built by executor.
 * https://developers.google.com/workspace/drive/api/guides/manage-uploads
 */
export const DRIVE_UPLOAD_ACTION = action("Upload UTF-8 text to Drive (maximum 8 KiB)", "write", {
  name: text(255, /^[^\x00-\x1f\x7f]+$/),
  content: { schema: z.string().max(8 * 1024).refine(value => Buffer.byteLength(value) <= 8 * 1024), param: { type: "string", required: true, maxLength: 8 * 1024 } },
  mimeType: optional(text(128, /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/)),
  folderId: optional(text(256, /^[A-Za-z0-9_-]+$/)),
}, { method: "POST", url: "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,parents,webViewLink" });
