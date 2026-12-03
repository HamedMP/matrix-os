import { z } from "zod/v4";

export const ZendeskTenant = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const ZendeskSubject = z.string().max(80).refine(subject => {
  const [tenant, id, extra] = subject.split(":");
  return extra === undefined && ZendeskTenant.safeParse(tenant).success && /^[1-9][0-9]{0,15}$/.test(id ?? "");
});

export function zendeskOrigin(tenant: string) {
  return `https://${ZendeskTenant.parse(tenant)}.zendesk.com`;
}

export function zendeskTenantOf(subject?: string) {
  const value = ZendeskSubject.safeParse(subject);
  return value.success ? value.data.split(":", 1)[0] : undefined;
}
