// Turns order rows from Supabase into the app's Order type (lib/orders.ts).
// Used by tracking (lib/track.ts) and the staff pages (lib/staff-data.ts).

import { formatFileSize } from "@/lib/files";
import type { DesignStatus, Order, PaymentMethod, PaymentRecord } from "@/lib/orders";
import type { PaymentStatus } from "@/lib/payments";
import type { LineDetails, ServiceKind } from "@/lib/services";
import type { OrderStatus } from "@/lib/status";

// The columns we read. Must match supabase/001_tables.sql.
const ORDER_COLUMNS =
  "ref, source, customer_name, customer_phone, customer_email, status, estimated_total, final_amount, final_note, " +
  "cancel_reason, remarks, payment_method, paid_amount, paid_at, created_at, ";
// Payment step (supabase/014_payments.sql)
const PAYMENT_COLUMNS =
  "payment_status, payment_amount, gcash_reference, receipt_path, payment_verified_label, payment_verified_at, payment_reject_reason, ";
const ORDER_CHILDREN =
  "order_items(position, service_name, category_name, kind, quantity, details, file_name, file_size_bytes, size_name, paper_name, color, pages, copies, " +
  "binding, lamination, rate, binding_price, lamination_price, line_total), " +
  "order_status_history(status, note, actor_label, at)";
// Design review and payment history (supabase/015_partial_payments_design_review.sql)
const COLUMNS_015 =
  ", design_status, design_note, design_reviewed_label, design_reviewed_at, " +
  "order_payments(id, amount, method, reference, note, source, received_at, recorded_label)";
// Required downpayment rule and the screenshot of each confirmed payment (supabase/016_gcash_downpayment.sql)
const COLUMNS_016 =
  ", design_status, design_note, design_reviewed_label, design_reviewed_at, downpayment_type, downpayment_value, " +
  "order_payments(id, amount, method, reference, note, source, received_at, recorded_label, receipt_path)";
// The balance left after each payment, for its receipt (supabase/017_walkin_payments_receipts.sql)
const COLUMNS_017 = COLUMNS_016.replace("receipt_path)", "receipt_path, balance_after)");
export const ORDER_SELECT = ORDER_COLUMNS + PAYMENT_COLUMNS + ORDER_CHILDREN + COLUMNS_017;
const ORDER_SELECT_BEFORE_017 = ORDER_COLUMNS + PAYMENT_COLUMNS + ORDER_CHILDREN + COLUMNS_016;
const ORDER_SELECT_BEFORE_016 = ORDER_COLUMNS + PAYMENT_COLUMNS + ORDER_CHILDREN + COLUMNS_015;
const ORDER_SELECT_BEFORE_015 = ORDER_COLUMNS + PAYMENT_COLUMNS + ORDER_CHILDREN;
const ORDER_SELECT_BEFORE_014 = ORDER_COLUMNS + ORDER_CHILDREN;

// "Not set up yet" errors: 42703 = unknown column, PGRST200 = unknown table link (e.g. order_payments)
const missing = (code?: string) => code === "42703" || code === "PGRST200";

// Runs an orders query with the newest columns, or without them if 017 / 016 / 015 / 014 haven't been run yet,
// so the site keeps working while the database is being updated.
export async function selectOrders<T extends { error: { code?: string; message: string } | null }>(run: (columns: string) => PromiseLike<T>): Promise<T> {
  const result = await run(ORDER_SELECT);
  if (!missing(result.error?.code)) return result;
  console.error("Receipt balances not loaded (run supabase/017_walkin_payments_receipts.sql?)", result.error?.message);
  const before017 = await run(ORDER_SELECT_BEFORE_017);
  if (!missing(before017.error?.code)) return before017;
  console.error("Downpayment not loaded (run supabase/016_gcash_downpayment.sql?)", before017.error?.message);
  const before016 = await run(ORDER_SELECT_BEFORE_016);
  if (!missing(before016.error?.code)) return before016;
  console.error("Design/payment history not loaded (run supabase/015_partial_payments_design_review.sql?)", before016.error?.message);
  const before015 = await run(ORDER_SELECT_BEFORE_015);
  if (!missing(before015.error?.code)) return before015;
  console.error("Payment columns not loaded (run supabase/014_payments.sql?)", before015.error?.message);
  return run(ORDER_SELECT_BEFORE_014);
}

export type OrderRow = {
  ref: string;
  source: "online" | "walk-in";
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  status: OrderStatus;
  estimated_total: number;
  final_amount: number | null;
  final_note: string | null;
  cancel_reason: string | null;
  remarks: string | null;
  payment_method: PaymentMethod | null;
  paid_amount: number | null;
  paid_at: string | null;
  created_at: string;
  // Missing (undefined) before 014 is run
  payment_status?: PaymentStatus;
  payment_amount?: number | null;
  gcash_reference?: string | null;
  receipt_path?: string | null; // never sent to the browser: only whether there is one
  payment_verified_label?: string | null;
  payment_verified_at?: string | null;
  payment_reject_reason?: string | null;
  order_items: {
    position: number;
    service_name: string;
    category_name: string | null;
    kind: ServiceKind;
    quantity: number;
    details: LineDetails | null;
    file_name: string | null;
    file_size_bytes: number | null;
    size_name: string | null;
    paper_name: string | null;
    color: boolean | null;
    pages: number | null;
    copies: number | null;
    binding: boolean;
    lamination: boolean;
    rate: number | null;
    line_total: number | null;
    binding_price: number;
    lamination_price: number;
  }[];
  order_status_history: { status: OrderStatus; note: string | null; actor_label: string; at: string }[];
  // Missing (undefined) before 015 is run
  design_status?: DesignStatus;
  design_note?: string | null;
  design_reviewed_label?: string | null;
  design_reviewed_at?: string | null;
  order_payments?: {
    id: number;
    amount: number;
    method: PaymentMethod;
    reference: string | null;
    note: string | null;
    source: PaymentRecord["source"];
    received_at: string;
    recorded_label: string;
    receipt_path?: string | null; // never sent to the browser: only whether there is one
    balance_after?: number | null; // missing before 017
  }[];
  // Missing (undefined) before 016 is run
  downpayment_type?: "percent" | "fixed" | null;
  downpayment_value?: number | null;
};

// Numeric columns can arrive as text, so always pass them through Number()
export function rowToOrder(row: OrderRow): Order {
  const order: Order = {
    ref: row.ref,
    source: row.source,
    customer: { name: row.customer_name, phone: row.customer_phone, email: row.customer_email ?? undefined },
    items: [...row.order_items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        serviceName: i.service_name,
        categoryName: i.category_name ?? "",
        kind: i.kind,
        quantity: i.quantity,
        details: i.details ?? {},
        fileName: i.file_name,
        fileSize: i.file_size_bytes === null ? null : formatFileSize(Number(i.file_size_bytes)),
        size: i.size_name,
        paper: i.paper_name,
        color: i.color,
        pages: i.pages,
        copies: i.copies,
        binding: i.binding,
        lamination: i.lamination,
        rate: i.rate === null ? null : Number(i.rate),
        addOnsTotal: Math.round((Number(i.binding_price) + Number(i.lamination_price)) * 100) / 100,
        lineTotal: i.line_total === null ? null : Number(i.line_total),
      })),
    status: row.status,
    history: [...row.order_status_history]
      .sort((a, b) => a.at.localeCompare(b.at))
      // The database writes "Paid ₱120.00 gcash"; show it as "GCash" (PAYMENT_LABELS)
      .map((h) => ({ status: h.status, at: h.at, by: h.actor_label, note: h.note?.replace(/^(Paid ₱[\d,.]+) gcash\b/, "$1 GCash") ?? undefined })),
    createdAt: row.created_at,
  };
  if (row.final_amount !== null) order.final = { amount: Number(row.final_amount), note: row.final_note ?? "" };
  if (row.cancel_reason) order.cancelReason = row.cancel_reason;
  if (row.remarks) order.remarks = row.remarks;
  if (row.payment_method && row.paid_at) {
    // Who took the payment = who marked it completed
    const by = order.history.findLast((h) => h.status === "completed")?.by ?? "";
    order.payment = { method: row.payment_method, amount: Number(row.paid_amount ?? 0), at: row.paid_at, by };
  }
  if (row.design_status && row.design_status !== "not_needed") {
    order.design = {
      status: row.design_status,
      note: row.design_note ?? undefined,
      reviewedBy: row.design_reviewed_label ?? undefined,
      reviewedAt: row.design_reviewed_at ?? undefined,
    };
  }
  if (row.order_payments) {
    order.payments = [...row.order_payments]
      .sort((a, b) => a.received_at.localeCompare(b.received_at))
      .map((p) => ({
        id: Number(p.id),
        amount: Number(p.amount),
        method: p.method,
        reference: p.reference ?? undefined,
        note: p.note ?? undefined,
        source: p.source,
        at: p.received_at,
        by: p.recorded_label,
        hasReceipt: Boolean(p.receipt_path),
        balanceAfter: p.balance_after === null || p.balance_after === undefined ? undefined : Number(p.balance_after),
      }));
  }
  if (row.downpayment_type && row.downpayment_value !== null && row.downpayment_value !== undefined) {
    order.downpayment = { type: row.downpayment_type, value: Number(row.downpayment_value) };
  }
  // The method chosen at checkout and what happened to it (orders from before 014 have no method)
  if (row.payment_method && row.payment_status) {
    order.paymentInfo = {
      method: row.payment_method,
      status: row.payment_status,
      amount: row.payment_amount === null || row.payment_amount === undefined ? null : Number(row.payment_amount),
      reference: row.gcash_reference ?? undefined,
      hasReceipt: Boolean(row.receipt_path),
      verifiedBy: row.payment_verified_label ?? undefined,
      verifiedAt: row.payment_verified_at ?? undefined,
      rejectReason: row.payment_reject_reason ?? undefined,
    };
  }
  return order;
}
