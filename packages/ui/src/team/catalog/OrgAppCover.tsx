import type { OrgAppPreview } from "./catalog-fixtures.js";

export function OrgAppCover({ app }: { app: OrgAppPreview }) {
  return <div className="org-app-cover" data-app={app.id} aria-hidden="true"><i /></div>;
}
