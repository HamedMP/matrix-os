import { z } from "zod/v4";

/**
 * `GET /billing/details` (spec 2792 LC-9, Figma 3g.16 3050:15183): the
 * payment method and invoices, 12 per page, AI credit purchases included.
 * Card changes and cancellation go through the Stripe portal; nothing here
 * carries a full card number or a provider error.
 */
export const BILLING_INVOICES_PER_PAGE = 12;

export const BillingPaymentMethodSchema = z.object({
  brand: z.string().min(1).max(24),
  last4: z.string().regex(/^\d{4}$/),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
}).strict();

export const BillingInvoiceSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_]+$/),
  createdAt: z.iso.datetime(),
  amountMinor: z.number().int().min(0),
  currency: z.string().regex(/^[a-z]{3}$/),
  status: z.enum(["paid", "open", "void", "uncollectible", "draft"]),
  description: z.string().max(80),
  /** Stripe-hosted PDF, https only; null when Stripe has none yet. */
  pdfUrl: z.url({ protocol: /^https$/ }).max(2048).nullable(),
}).strict();
export type BillingInvoice = z.infer<typeof BillingInvoiceSchema>;

export const BillingDetailsSchema = z.object({
  /** When the primary computer's plan renews; null without an active subscription. */
  renewsAt: z.iso.datetime().nullable(),
  paymentMethod: BillingPaymentMethodSchema.nullable(),
  invoices: z.array(BillingInvoiceSchema).max(BILLING_INVOICES_PER_PAGE),
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: z.string().max(64).regex(/^[A-Za-z0-9_]+$/).nullable(),
}).strict();
export type BillingDetails = z.infer<typeof BillingDetailsSchema>;
