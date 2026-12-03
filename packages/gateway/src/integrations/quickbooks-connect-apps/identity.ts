import { z } from "zod/v4";

export const QuickBooksRealm = z.string().max(32).regex(/^\d+$/);
export const QuickBooksEnvironment = z.enum(["sandbox", "production"]);
export type QuickBooksEnvironment = z.infer<typeof QuickBooksEnvironment>;

export const QUICKBOOKS_ACCOUNTING_SCOPE = "com.intuit.quickbooks.accounting";
export const quickBooksApiOrigins = {
  production: "https://quickbooks.api.intuit.com",
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
} as const;

export interface QuickBooksClient {
  clientId: string;
  environment: QuickBooksEnvironment;
}

export function quickBooksRealmOf(subject: string | undefined, environment: QuickBooksEnvironment) {
  const [storedEnvironment, realm, extra] = subject?.split(":") ?? [];
  if (storedEnvironment !== environment || extra !== undefined) return null;
  const result = QuickBooksRealm.safeParse(realm);
  return result.success ? result.data : null;
}
