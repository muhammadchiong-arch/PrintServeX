"use client";

import { Banknote, CircleAlert, Clock, Smartphone } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/cn";
import { formatPeso } from "@/lib/format";
import type { PaymentMethod } from "@/lib/orders";
import {
  amountToPayNow,
  checkGcashRef,
  downpaymentText,
  GCASH_OFF,
  gcashReady,
  gcashUnavailable,
  METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  requiredDownpayment,
  type PaymentChoice,
  type PaymentSettings,
} from "@/lib/payments";
import { AmountRow, GcashProofFields, GcashQrPanel } from "./GcashParts";

type PaymentStepProps = {
  settings: PaymentSettings;
  choice: PaymentChoice;
  total: number; // the same estimated total as the price summary
  quoteCount: number; // lines whose price staff confirm later
  walkIn: boolean; // staff entering a walk-in: cash at the counter or GCash, receipt optional
  showProblems: boolean; // after "Review order" was pressed
  problem: string | null; // what still blocks Review (lib/payments.ts paymentProblem)
  onChange: (patch: Partial<PaymentChoice>) => void;
};

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <h2 className="font-sans text-xs font-semibold uppercase tracking-[0.06em] text-slate">{children}</h2>
);

// Step 4. Online customers pay by GCash only: at least the required downpayment (Settings → Payment).
// Nothing is charged here; staff check every GCash payment before it counts.
export function PaymentStep(props: PaymentStepProps) {
  return props.walkIn ? <WalkInPayment {...props} /> : <CustomerPayment {...props} />;
}

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" className="flex gap-2 rounded-lg bg-cancelled-tint p-3 text-sm text-cancelled">
      <CircleAlert size={20} aria-hidden className="shrink-0" />
      {text}
    </p>
  );
}

function CustomerPayment({ settings, choice, total, quoteCount, showProblems, problem, onChange }: PaymentStepProps) {
  const order = { quoteCount, total };
  const payNow = amountToPayNow(settings, order, choice.payFull);
  const required = requiredDownpayment(total, settings.downpayment);
  const refError = showProblems && payNow !== null ? checkGcashRef(choice.reference) : null;
  const receiptMissing = showProblems && payNow !== null && !choice.receipt && settings.receiptRequired;

  return (
    <div className="flex flex-col gap-3 lg:gap-4">
      <Card padding="sm" className="flex flex-col gap-2 text-sm lg:p-6">
        <SectionTitle>Payment</SectionTitle>
        <AmountRow label="Order total" value={quoteCount > 0 ? `${formatPeso(total)} + items to confirm` : formatPeso(total)} strong />
        <p className="flex items-center gap-2 text-slate">
          <Smartphone size={16} aria-hidden className="shrink-0 text-blue" />
          <span>
            Online orders are paid by <b className="text-navy">GCash</b>.
          </span>
        </p>
      </Card>

      {!gcashReady(settings) ? (
        <Problem text={GCASH_OFF} />
      ) : payNow === null ? (
        // A price confirmed by staff: the order is placed now, the downpayment is paid later
        <Card padding="sm" className="flex flex-col gap-2 text-sm lg:p-6">
          <SectionTitle>Pay after we confirm the price</SectionTitle>
          <p>
            Some items are priced by staff after they check your order. Place the order now. When the final price is ready, open the tracking page
            with your reference number and pay the required downpayment ({downpaymentText(settings.downpayment)}) by GCash.
          </p>
          <p className="text-slate">We start printing once your downpayment is confirmed.</p>
          <AmountRow label="Payment status" value={PAYMENT_STATUS_LABELS.unpaid} />
        </Card>
      ) : (
        <Card padding="sm" className="flex flex-col gap-4 text-sm lg:p-6">
          <SectionTitle>GCash payment</SectionTitle>

          <div className="flex flex-col gap-2">
            <AmountRow label="Order total" value={formatPeso(total)} />
            <AmountRow label="Required downpayment" hint={downpaymentText(settings.downpayment)} value={formatPeso(required)} />
            {required < total && (
              <fieldset className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <legend className="sr-only">How much will you pay now?</legend>
                {[
                  { full: false, label: "Pay the downpayment", amount: required },
                  { full: true, label: "Pay in full", amount: total },
                ].map((o) => {
                  const selected = choice.payFull === o.full;
                  return (
                    <label
                      key={o.label}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue",
                        selected ? "border-blue bg-blue-tint shadow-[inset_0_0_0_1px_var(--blue)]" : "border-border hover:border-[#b9c6da]",
                      )}
                    >
                      <input type="radio" name="pay-amount" checked={selected} onChange={() => onChange({ payFull: o.full })} className="sr-only" />
                      <span className="font-medium">{o.label}</span>
                      <span className="tabular font-semibold">{formatPeso(o.amount)}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            <div className="mt-1 flex flex-col gap-2 border-t border-border pt-2">
              <AmountRow label="Amount to pay through GCash" value={formatPeso(payNow)} strong />
              <AmountRow label="Remaining balance" hint="Pay it on the tracking page or at pickup" value={formatPeso(Math.max(0, total - payNow))} />
            </div>
          </div>

          <GcashQrPanel settings={settings} amount={payNow} />

          <div className="flex flex-col gap-3 border-t border-border pt-3">
            <SectionTitle>Payment information</SectionTitle>
            <GcashProofFields
              reference={choice.reference}
              receipt={choice.receipt}
              receiptRequired={settings.receiptRequired}
              referenceError={refError}
              receiptMissing={receiptMissing}
              onChange={onChange}
            />
          </div>

          <p className="flex gap-2 rounded-lg bg-pending-tint p-3 text-xs">
            <Clock size={16} aria-hidden className="shrink-0 text-pending" />
            <span>
              Payment status after you submit: <b>{PAYMENT_STATUS_LABELS.pending_verification}</b>. Staff check the payment in GCash. A screenshot
              alone isn&apos;t proof, so it counts only after they confirm it.
            </span>
          </p>
        </Card>
      )}

      {showProblems && problem && !refError && !receiptMissing && problem !== GCASH_OFF && <Problem text={problem} />}
    </div>
  );
}

// Staff at the counter: cash, or GCash shown on the customer's phone (the whole total)
function WalkInPayment({ settings, choice, total, quoteCount, showProblems, problem, onChange }: PaymentStepProps) {
  const gcashOff = gcashUnavailable(settings, quoteCount, total);
  const refError = choice.method === "gcash" && showProblems ? checkGcashRef(choice.reference) : null;
  const methods: { value: PaymentMethod; icon: typeof Banknote; text: string; off: string | null }[] = [
    { value: "cash", icon: Banknote, text: "The customer pays cash at the counter (now or at pickup).", off: null },
    { value: "gcash", icon: Smartphone, text: "The customer pays the shop's GCash QR now.", off: gcashOff },
  ];

  return (
    <div className="flex flex-col gap-3 lg:gap-4">
      <Card padding="sm" className="flex flex-col gap-2 text-sm lg:p-6">
        <AmountRow label="Reference number" value="Given after you create the order" />
        <AmountRow label="Order total" value={formatPeso(total)} strong />
        {quoteCount > 0 && <p className="text-xs font-medium text-slate">Some prices are confirmed by staff, so the total may change.</p>}
      </Card>

      <fieldset>
        <legend className="mb-2 text-sm font-medium">Payment method</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:gap-3">
          {methods.map((m) => {
            const selected = choice.method === m.value;
            const disabled = m.off !== null;
            return (
              <label
                key={m.value}
                className={cn(
                  "relative flex min-h-[96px] flex-col gap-2 rounded-xl border bg-surface p-3 transition-[border-color,background-color,box-shadow] duration-150 ease-snap has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue lg:p-4",
                  disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                  selected ? "border-blue bg-blue-tint shadow-[inset_0_0_0_1px_var(--blue)]" : "border-border",
                  !selected && !disabled && "hover:border-[#b9c6da]",
                  showProblems && !choice.method && "border-cancelled",
                )}
              >
                <input type="radio" name="payment-method" value={m.value} checked={selected} disabled={disabled} onChange={() => onChange({ method: m.value })} className="sr-only" />
                <span className={cn("flex size-9 items-center justify-center rounded-lg", selected ? "bg-blue text-white" : "bg-processing-tint text-blue")}>
                  <m.icon size={18} aria-hidden />
                </span>
                <span className="text-sm font-semibold leading-tight">{METHOD_LABELS[m.value]}</span>
                <span className="text-xs leading-snug text-slate">{m.off ?? m.text}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {choice.method === "gcash" && !gcashOff && (
        <Card padding="sm" className="flex flex-col gap-4 text-sm lg:p-6">
          <SectionTitle>GCash</SectionTitle>
          <AmountRow label="Amount to pay" value={formatPeso(total)} strong />
          <GcashQrPanel settings={settings} amount={total} payer="the customer's" />
          <GcashProofFields reference={choice.reference} receipt={choice.receipt} receiptRequired={false} referenceError={refError} receiptMissing={false} onChange={onChange} />
        </Card>
      )}

      {showProblems && problem && !refError && <Problem text={problem} />}
    </div>
  );
}
