import { ChartColumn, Check, CreditCard, FileText, Mail, RefreshCw, type LucideIcon } from "lucide-react";
import type { SimpleItemKind } from "@matrix-os/contracts/simple-mode";

/** Row icons for Simple mode items (Figma 31.1 rows): one icon per kind, never a raw name from data. */
export const SIMPLE_ITEM_ICONS: Record<SimpleItemKind, LucideIcon> = {
  payment: CreditCard,
  message: Mail,
  check: Check,
  report: ChartColumn,
  sync: RefreshCw,
  document: FileText,
};
