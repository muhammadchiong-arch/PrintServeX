import { isLaminationSize, LAMINATION_LABELS, printedSheets } from "@/lib/price";
import { areaSqFt, BACKGROUND_LABELS, sizeText, type LineDetails, type ServiceKind } from "@/lib/services";
import { requiredDownpayment, type DownpaymentRule, type PaymentStatus } from "@/lib/payments";
import type { OrderStatus } from "@/lib/status";

// One line of an order: a service with its options, and at most one file.
// Names and prices are copied when the order is placed, so later changes never affect it.
export type OrderItem = {
  serviceName: string; // e.g. "Thesis", "2×2 ID Photo"
  categoryName: string; // e.g. "Document Printing"
  kind: ServiceKind;
  quantity: number; // copies for documents
  details: LineDetails; // the options of non-document services (see lib/services.ts)
  fileName: string | null; // null = no file (e.g. "Design it for me")
  fileSize: string | null; // e.g. "3.1 MB"
  // Document Printing only (null for other services)
  size: string | null; // paper size name, e.g. "A4"
  paper: string | null; // paper type name, e.g. "Bond 80gsm"
  color: boolean | null;
  pages: number | null;
  copies: number | null;
  binding: boolean;
  lamination: boolean;
  rate: number | null; // ₱ per page when the order was placed
  addOnsTotal: number; // ₱ binding + lamination for this file, when the order was placed
  lineTotal: number | null; // ₱ for this line, or null = price to be confirmed by staff
};

export type StatusEvent = {
  status: OrderStatus;
  at: string; // ISO date-time
  by: string; // staff name, or "Customer" / "Online order"
  note?: string;
};

export type PaymentMethod = "cash" | "gcash";

export type Order = {
  ref: string; // PSX-YYYYMMDD-0000
  source: "online" | "walk-in";
  customer: { name: string; phone: string; email?: string };
  items: OrderItem[];
  status: OrderStatus;
  history: StatusEvent[]; // oldest first
  createdAt: string;
  final?: { amount: number; note: string }; // set by staff after checking the files
  cancelReason?: string;
  remarks?: string; // staff only
  payment?: { method: PaymentMethod; amount: number; at: string; by: string }; // recorded when completed
  paymentInfo?: PaymentInfo; // chosen at checkout (Step 4); missing on orders from before it existed
  payments?: PaymentRecord[]; // every payment received, oldest first (missing before 015 is run)
  design?: DesignReview; // tarpaulin / design orders with the customer's file (supabase/015)
  downpayment?: DownpaymentRule; // online orders from 016 on: the rule when the order was placed
};

// One payment received (supabase/015 order_payments). Payments are never edited or deleted.
export type PaymentRecord = {
  id: number;
  amount: number;
  method: PaymentMethod;
  reference?: string; // online payment reference number
  note?: string;
  source: "counter" | "online" | "before_015"; // before_015 = copied from an order paid before payment history existed
  at: string;
  by: string; // staff name
  hasReceipt?: boolean; // a GCash screenshot is kept with this payment (staff open it with a short-lived link)
  balanceAfter?: number; // the balance left right after this payment, for its receipt (supabase/017)
};

// Business rule: large-format and design orders with the customer's own file are checked by staff
// before printing. "revision" = the customer must send a corrected file.
export type DesignStatus = "not_needed" | "pending" | "approved" | "revision";
export type DesignReview = { status: Exclude<DesignStatus, "not_needed">; note?: string; reviewedBy?: string; reviewedAt?: string };

export const DESIGN_LABELS: Record<DesignReview["status"], string> = {
  pending: "Design waiting for review",
  approved: "Design approved",
  revision: "Revision requested",
};

// Money received so far, and what is still owed. Business rule: balance = order total − all payments.
// Orders from before 015 have no history: then the payment recorded at completion counts.
export function paidSoFar(o: Order): number {
  if (o.payments) return Math.round(o.payments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  return o.payment?.amount ?? 0;
}
export const balanceDue = (o: Order) => Math.max(0, Math.round((amountDue(o) - paidSoFar(o)) * 100) / 100);

// Unpaid / Partially paid / Fully paid (and the online-payment states). The database keeps it
// in orders.payment_status; orders read before 014 work it out from the money received.
export function paymentStatusOf(o: Order): PaymentStatus {
  if (o.paymentInfo) return o.paymentInfo.status;
  const paid = paidSoFar(o);
  if (o.payment || (paid > 0 && paid >= amountDue(o))) return "paid";
  return paid > 0 ? "partial" : "unpaid";
}

// How the customer chose to pay, and what happened to it (supabase/014_payments.sql).
// amount: what the customer was asked to pay online (GCash only).
export type PaymentInfo = {
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number | null;
  reference?: string; // GCash reference number
  hasReceipt: boolean; // the receipt itself is only opened by staff, with a short-lived link
  verifiedBy?: string;
  verifiedAt?: string;
  rejectReason?: string;
};

// "gcash" is the value saved in the database (supabase/006, 008). People see "Online payment":
// GCash, Maya or a bank transfer, checked by staff at the counter.
export const PAYMENT_LABELS: Record<PaymentMethod, string> = { cash: "Cash", gcash: "GCash" };

// Prices are stored per item when the order is placed, so later price changes don't affect it
export function itemPrinting(i: OrderItem): number {
  if (i.kind !== "document" || i.pages === null || i.copies === null || i.rate === null) return 0;
  return Math.round(i.pages * i.copies * i.rate * 100) / 100;
}
// "?? 0": orders kept in the browser from before this field existed
export const itemAddOns = (i: OrderItem): number => i.addOnsTotal ?? 0;
// The saved line total. Orders kept in the browser from before services existed have none.
// A "price confirmed by staff" line still counts its known add-ons (e.g. a photo's lamination).
export const itemTotal = (i: OrderItem) => (i.lineTotal !== undefined ? (i.lineTotal ?? itemAddOns(i)) : itemPrinting(i) + itemAddOns(i));
// Business rule: lines without a price are priced by staff (set as the final price)
export const isQuote = (i: OrderItem) => i.lineTotal === null;
export const quoteCount = (o: Order) => o.items.filter(isQuote).length;

// The lamination add-on of a saved line (document or Photo & ID): size, price each, how many and subtotal.
// Documents: one per printed sheet (double-sided: 2 pages per sheet). Photos: one per piece (quantity).
// null = no lamination, or an order placed before lamination had sizes.
export function laminationLine(i: OrderItem) {
  const d = i.details ?? {};
  if (!i.lamination || !isLaminationSize(d.laminationSize) || typeof d.laminationRate !== "number") return null;
  const quantity = i.kind === "document" ? printedSheets(i.pages ?? 0, i.copies ?? 0, d.sides) : i.quantity;
  return {
    addOn: "Lamination",
    size: LAMINATION_LABELS[d.laminationSize],
    unitPrice: d.laminationRate,
    quantity,
    subtotal: Math.round(d.laminationRate * quantity * 100) / 100,
  };
}

// "Lamination A4", or just "Lamination" for orders placed before lamination had sizes
export const laminationLabel = (i: OrderItem) => {
  const line = laminationLine(i);
  return line ? `Lamination ${line.size}` : "Lamination";
};

export const estimatedTotal = (o: Order) => o.items.reduce((sum, i) => sum + itemTotal(i), 0);

// The amount the customer pays: the final price if staff set one, otherwise the estimate
export const amountDue = (o: Order) => o.final?.amount ?? estimatedTotal(o);

// The required downpayment in pesos (supabase/016). null = none required (walk-ins, older orders),
// or not known yet (a price confirmed by staff and no final price yet).
export function requiredDownpaymentOf(o: Order): number | null {
  if (!o.downpayment) return null;
  if (quoteCount(o) > 0 && !o.final) return null;
  return requiredDownpayment(amountDue(o), o.downpayment);
}
// Online orders placed under the GCash-only rules (supabase/016): every payment is GCash, confirmed by an admin
export const isGcashOnly = (o: Order) => o.source === "online" && o.downpayment !== undefined;

// How much of the required downpayment is still missing (0 = enough confirmed to start printing)
export function downpaymentMissing(o: Order): number {
  const required = requiredDownpaymentOf(o);
  if (required === null) return 0;
  return Math.max(0, Math.round((required - paidSoFar(o)) * 100) / 100);
}

// "A4 · Bond 80gsm · B&W · 24 pp × 2 · Binding" or "White background · × 2"
export function describeItem(i: OrderItem): string {
  const d = i.details ?? {};
  let parts: (string | null | undefined | false)[];
  switch (i.kind ?? "document") {
    case "document":
      parts = [i.size, i.paper, i.color ? "Color" : "B&W", `${i.pages} pp × ${i.copies}`, i.binding && "Binding", i.lamination && laminationLabel(i), d.sides === "double" && "Double-sided"];
      break;
    case "large_format": {
      const area = areaSqFt(d);
      parts = [sizeText(d), area !== null && `${area} sq ft`, `× ${i.quantity}`];
      break;
    }
    default:
      parts = [
        d.sizeName,
        i.kind === "school_business" && (d.color ? "Color" : "B&W"),
        i.kind === "photo" && d.photoSizeName,
        i.kind === "photo" && d.nameTag !== undefined && `Name tag: ${d.nameTag}`,
        d.background && BACKGROUND_LABELS[d.background],
        i.kind === "photo" && i.lamination && laminationLabel(i),
        i.kind === "design" && (d.mode === "file" ? "Own file" : "Design service"),
        d.sizeText,
        `× ${i.quantity}`,
      ];
  }
  return parts.filter(Boolean).join(" · ");
}

// Business rule: reference numbers look like PSX-20261001-0042 (date + 4-digit number)
export const REF_PATTERN = /^PSX-\d{8}-\d{4}$/;

// Business rule: the next step staff can take for each status (S4 shows only this)
export const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  pending: "processing",
  processing: "ready",
  ready: "completed",
};

// Orders can be cancelled until they are ready for pickup
export const canCancel = (s: OrderStatus) => s === "pending" || s === "processing";
