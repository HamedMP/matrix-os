import { createGoogleWorkspaceJsonAction } from "./json-action.js";

export const GOOGLE_SLIDES_SCOPE = "https://www.googleapis.com/auth/presentations";

export function createGoogleSlidesAction({ fetcher }: { fetcher?: typeof fetch } = {}) {
  return createGoogleWorkspaceJsonAction({
    service: "google_slides", scope: GOOGLE_SLIDES_SCOPE, collection: "https://slides.googleapis.com/v1/presentations", fetcher,
  });
}
