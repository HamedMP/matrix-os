import { createGoogleWorkspaceJsonAction } from "./json-action.js";

export const GOOGLE_DOCS_SCOPE = "https://www.googleapis.com/auth/documents";

export function createGoogleDocsAction({ fetcher }: { fetcher?: typeof fetch } = {}) {
  return createGoogleWorkspaceJsonAction({
    service: "google_docs", scope: GOOGLE_DOCS_SCOPE, collection: "https://docs.googleapis.com/v1/documents", fetcher,
  });
}
