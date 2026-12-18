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
// amountText: the downpayment / partial amount typed (at least the required downpayment; empty = the minimum).
export type PaymentChoice = { method: PaymentMethod | null; reference: string; receipt: File | null; payFull: boolean; amountText: string };
export const EMPTY_PAYMENT: PaymentChoice = { method: null, reference: "", receipt: null, payFull: false, amountText: "" };
export const WALK_IN_PAYMENT: PaymentChoice = { ...EMPTY_PAYMENT, payFull: true };
export const CUSTOMER_PAYMENT: PaymentChoice = { ...EMPTY_PAYMENT, method: "gcash" };

// Cash is only ever recorded by staff at the counter
export const METHOD_LABELS: Record<PaymentMethod, string> = { cash: "Cash", gcash: "GCash" };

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




// What is paid now (online: by GCash, checked by an admin; walk-in: received by staff).
// Full payment = the whole total. Downpayment / partial payment = the amount typed, or the required
// downpayment when nothing is typed. null = nothing now (a price confirmed by staff first). NaN = not a number.
export function chosenAmount(settings: PaymentSettings, order: { quoteCount: number; total: number }, choice: PaymentChoice): number | null {
  if (order.quoteCount > 0 || order.total <= 0) return null;
  if (choice.payFull) return order.total;
  if (choice.amountText.trim() === "") return requiredDownpayment(order.total, settings.downpayment);
  const value = Number(choice.amountText);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
}

// Business rule: at least the required downpayment, never more than the total
export function payAmountProblem(amount: number | null, settings: PaymentSettings, total: number): string | null {
  if (amount === null) return null;
  if (!Number.isFinite(amount) || amount <= 0) return "Enter the amount to pay.";
  const required = requiredDownpayment(total, settings.downpayment);
  if (amount < required) return `The minimum downpayment is ${formatAmount(required)}.`;
  if (amount > total) return `The order total is only ${formatAmount(total)}.`;
  return null;
}

const formatAmount = (n: number) => `₱${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function gcashDetailsProblem(choice: PaymentChoice, receiptRequired: boolean): string | null {
  const refProblem = checkGcashRef(choice.reference);
  if (refProblem) return refProblem;
  if (choice.receipt) return checkReceipt(choice.receipt);
  if (receiptRequired) return "Upload a screenshot of your GCash receipt.";
  return null;
}

// What still stops the customer from going to Review (null = ready).
// walkIn: staff choose cash or GCash, full payment or a downpayment, and record what they received
// (GCash seen on the customer's phone; screenshot optional).
export function paymentProblem(
  choice: PaymentChoice,
  settings: PaymentSettings,
  order: { quoteCount: number; total: number },
  walkIn: boolean,
): string | null {
  if (walkIn) {
    const amount = chosenAmount(settings, order, choice);
    if (amount === null) return null; // paid after staff set the final price
    if (!choice.method) return "Choose cash or GCash.";
    const amountProblem = payAmountProblem(amount, settings, order.total);
    if (amountProblem) return amountProblem;
    return choice.method === "cash" ? null : gcashDetailsProblem(choice, false);
  }
  // Online: GCash only
  if (!gcashReady(settings)) return GCASH_OFF;
  const amount = chosenAmount(settings, order, choice);
  if (amount === null) return null; // pays after staff confirm the price
  return payAmountProblem(amount, settings, order.total) ?? gcashDetailsProblem(choice, settings.receiptRequired);
}

// Receipt number of one payment (order_payments.id): "PR-000123". Not a BIR official receipt.
export const receiptNo = (paymentId: number) => `PR-${String(paymentId).padStart(6, "0")}`;
