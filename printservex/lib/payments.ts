// Payment at checkout (Step 4). Used by the browser AND the server.
// The database rules are in supabase/014_payments.sql, 015 and 016_gcash_downpayment.sql.
// - Online customers pay by GCash only, at least the required downpayment (Settings → Payment).
//   Staff can still take cash at the counter (walk-ins, the balance at pickup).
// - The payment METHOD is how the customer pays; the payment STATUS is what really happened.
// - GCash is checked by staff by hand: a reference number or a receipt is never proof by itself.

import type { PaymentMethod } from "@/lib/orders";

export type PaymentStatus = "unpaid" | "partial" | "pending_verification" | "paid" | "rejected";

// The required downpayment: a percentage of the order total, or a fixed amount (never more than the total)
export type DownpaymentRule = { type: "percent" | "fixed"; value: number };
// Until the admin changes it: the whole total, as before 016
export const DEFAULT_DOWNPAYMENT: DownpaymentRule = { type: "percent", value: 100 };

export function requiredDownpayment(total: number, rule: DownpaymentRule): number {
  if (total <= 0) return 0;
  const amount = rule.type === "percent" ? (total * rule.value) / 100 : Math.min(rule.value, total);
  return Math.round(amount * 100) / 100;
}

export const downpaymentText = (rule: DownpaymentRule) => (rule.type === "percent" ? `${rule.value}% of the total` : `₱${rule.value.toLocaleString("en-PH", { minimumFractionDigits: 2 })}`);

// Settings → Payment (admin). qrUrl is the public link of the shop's GCash QR image.
export type PaymentSettings = {
  gcashEnabled: boolean;
  qrPath: string | null;
  qrUrl: string | null;
  accountName: string;
  instructions: string;
  receiptRequired: boolean;
  downpayment: DownpaymentRule;
};

// If Supabase can't be reached: online payment off (the order form says to contact the shop)
export const PAYMENT_FALLBACK: PaymentSettings = {
  gcashEnabled: false,
  qrPath: null,
  qrUrl: null,
  accountName: "",
  instructions: "",
  receiptRequired: true,
  downpayment: DEFAULT_DOWNPAYMENT,
};

// What was chosen in Step 4. The receipt file is uploaded with the order files.
// payFull: pay the whole total now instead of only the required downpayment.
// method: always GCash for customers; staff entering a walk-in can choose cash.
export type PaymentChoice = { method: PaymentMethod | null; reference: string; receipt: File | null; payFull: boolean };
export const EMPTY_PAYMENT: PaymentChoice = { method: null, reference: "", receipt: null, payFull: false };
export const CUSTOMER_PAYMENT: PaymentChoice = { ...EMPTY_PAYMENT, method: "gcash" };

// Cash is only ever recorded by staff at the counter
export const METHOD_LABELS: Record<PaymentMethod, string> = { cash: "Cash (at the counter)", gcash: "GCash" };

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: "Unpaid",
  partial: "Partially paid",
  pending_verification: "Awaiting verification",
  paid: "Fully paid",
  rejected: "Rejected",
};

// Receipts: a photo or screenshot of the GCash confirmation
export const RECEIPT_RULES = { types: ["jpg", "jpeg", "png"], maxMb: 5 } as const;

// "1234 567 890 123" → "1234567890123". GCash numbers are 13 digits; other wallets may use letters.
export const normalizeGcashRef = (raw: string) => raw.replace(/[\s-]+/g, "").toUpperCase();

export function checkGcashRef(raw: string): string | null {
  const ref = normalizeGcashRef(raw);
  if (ref === "") return "Enter the reference number from your GCash receipt.";
  if (!/^[A-Z0-9]+$/.test(ref)) return "Use only the letters and numbers of the reference number.";
  if (ref.length < 8 || ref.length > 30) return "That doesn't look like a full reference number. GCash numbers have 13 digits.";
  return null;
}

// Shown on the confirmation and tracking pages: only the last 4 characters
export const maskRef = (ref: string) => (ref.length <= 4 ? ref : `•••• ${ref.slice(-4)}`);

export function checkReceipt(file: File | { name: string; size: number }): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!(RECEIPT_RULES.types as readonly string[]).includes(ext)) return `${file.name}: upload the receipt as a JPG or PNG picture.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > RECEIPT_RULES.maxMb * 1024 * 1024) return `${file.name} is too big. The receipt must be ${RECEIPT_RULES.maxMb} MB or less.`;
  return null;
}

// Can GCash be used at all right now?
export const gcashReady = (settings: PaymentSettings) => settings.gcashEnabled && Boolean(settings.qrUrl);
export const GCASH_OFF = "Online payment isn't available right now. Please call or visit the shop to order.";

// What the customer pays now in Step 4 (null = nothing now: a price confirmed by staff first)
export function amountToPayNow(settings: PaymentSettings, order: { quoteCount: number; total: number }, payFull: boolean): number | null {
  if (order.quoteCount > 0 || order.total <= 0) return null;
  return payFull ? order.total : requiredDownpayment(order.total, settings.downpayment);
}

// Walk-in GCash: only when the whole price is known
export function gcashUnavailable(settings: PaymentSettings, quoteCount: number, total: number): string | null {
  if (!gcashReady(settings)) return "GCash isn't set up. Turn it on in Settings → Payment.";
  if (quoteCount > 0) return "Some prices are confirmed by staff first, so take cash at the counter.";
  if (total <= 0) return "There is nothing to pay yet.";
  return null;
}

function gcashDetailsProblem(choice: PaymentChoice, receiptRequired: boolean): string | null {
  const refProblem = checkGcashRef(choice.reference);
  if (refProblem) return refProblem;
  if (choice.receipt) return checkReceipt(choice.receipt);
  if (receiptRequired) return "Upload a screenshot of your GCash receipt.";
  return null;
}

// What still stops the customer from going to Review (null = ready).
// walkIn: staff choose cash or GCash and see the payment on the customer's phone (receipt optional).
export function paymentProblem(
  choice: PaymentChoice,
  settings: PaymentSettings,
  order: { quoteCount: number; total: number },
  walkIn: boolean,
): string | null {
  if (walkIn) {
    if (!choice.method) return "Choose how the customer pays.";
    if (choice.method === "cash") return null;
    const unavailable = gcashUnavailable(settings, order.quoteCount, order.total);
    return unavailable ?? gcashDetailsProblem(choice, false);
  }
  // Online: GCash only
  if (!gcashReady(settings)) return GCASH_OFF;
  if (amountToPayNow(settings, order, choice.payFull) === null) return null; // pays after staff confirm the price
  return gcashDetailsProblem(choice, settings.receiptRequired);
}
