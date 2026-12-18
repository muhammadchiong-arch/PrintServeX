"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, Smartphone } from "lucide-react";
import { AmountRow, GcashProofFields, GcashQrPanel } from "@/components/order/GcashParts";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import { contentTypeFor, ORDER_FILES_BUCKET } from "@/lib/files";
import { formatPeso } from "@/lib/format";
import { amountDue, balanceDue, downpaymentMissing, paidSoFar, quoteCount, requiredDownpaymentOf, type Order } from "@/lib/orders";
import { checkGcashRef, checkReceipt, gcashReady, type PaymentSettings } from "@/lib/payments";
import { supabase } from "@/lib/supabase";
import { prepareTrackedReceipt, sendTrackedPayment } from "@/lib/track-payment";

const sectionTitle = "text-xs font-semibold uppercase tracking-[0.06em] text-slate";

// Can the customer send a GCash payment for this order right now?
export function canPayOnline(order: Order, settings: PaymentSettings): boolean {
  if (!gcashReady(settings) || !order.payments) return false; // payment history needs 015
  if (order.source !== "online") return false; // walk-ins pay at the counter; staff record each payment
  if (order.status === "completed" || order.status === "cancelled") return false;
  if (order.paymentInfo?.status === "pending_verification") return false;
  if (quoteCount(order) > 0 && !order.final) return false; // the price isn't known yet
  return balanceDue(order) > 0;
}

// C5: pay the downpayment / the balance by GCash, or send again after a rejection.
// Staff check it before it counts; the status shows "Awaiting verification" until then.
export function PayOnline({ order, settings, code }: { order: Order; settings: PaymentSettings; code: string }) {
  const router = useRouter();
  const balance = balanceDue(order);
  const missing = downpaymentMissing(order);
  const required = requiredDownpaymentOf(order);
  const [amountText, setAmountText] = useState(String(missing > 0 ? missing : balance));
  const [reference, setReference] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = Number(amountText);
  const amountProblem =
    amountText.trim() === "" || !Number.isFinite(amount) || amount <= 0
      ? "Enter the amount you will pay."
      : amount > balance + 0.004
        ? `The balance is only ${formatPeso(balance)}.`
        : amount < missing - 0.004
          ? `Pay at least ${formatPeso(missing)} to complete the required downpayment.`
          : null;
  const refProblem = checkGcashRef(reference);
  const receiptProblem = receipt ? checkReceipt(receipt) : settings.receiptRequired ? "Upload a screenshot of your GCash receipt." : null;

  const send = async () => {
    setTried(true);
    setError(null);
    if (amountProblem || refProblem || receiptProblem) return;
    setSending(true);
    try {
      let receiptPath: string | null = null;
      if (receipt) {
        const ticket = await prepareTrackedReceipt(order.ref, code, receipt.name, receipt.size);
        if (!ticket.ok) return setError(ticket.error);
        const { error: uploadError } = await supabase.storage
          .from(ORDER_FILES_BUCKET)
          .uploadToSignedUrl(ticket.path, ticket.token, receipt, { contentType: contentTypeFor(receipt.name) });
        if (uploadError) return setError("Your screenshot couldn't be uploaded. Check your connection and try again.");
        receiptPath = ticket.path;
      }
      const result = await sendTrackedPayment({ ref: order.ref, code, amount, reference, receiptPath, receiptName: receipt?.name ?? null });
      if (!result.ok) return setError(result.error);
      router.refresh(); // shows "Awaiting verification"
    } catch {
      setError("We couldn't reach the server. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <Card padding="sm" className="flex flex-col gap-4 text-sm sm:p-6">
      <h2 className={cn(sectionTitle, "flex items-center gap-2")}>
        <Smartphone size={16} aria-hidden className="text-blue" />
        Pay by GCash
      </h2>
      <div className="flex flex-col gap-2">
        <AmountRow label="Order total" value={formatPeso(amountDue(order))} />
        <AmountRow label="Paid so far (confirmed)" value={formatPeso(paidSoFar(order))} />
        {required !== null && missing > 0 && <AmountRow label="Required downpayment still to pay" value={formatPeso(missing)} />}
        <AmountRow label="Remaining balance" value={formatPeso(balance)} strong />
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="w-44">
          <Input
            size="md"
            label="Amount to pay (₱)"
            inputMode="decimal"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            error={tried && amountProblem ? amountProblem : undefined}
          />
        </div>
        {missing > 0 && missing < balance && (
          <Button size="md" variant="secondary" onClick={() => setAmountText(String(missing))}>
            Downpayment
          </Button>
        )}
        <Button size="md" variant="secondary" onClick={() => setAmountText(String(balance))}>
          Full balance
        </Button>
      </div>

      <GcashQrPanel settings={settings} amount={amountProblem ? balance : amount} />

      <div className="flex flex-col gap-3 border-t border-border pt-3">
        <h3 className={sectionTitle}>Payment information</h3>
        <GcashProofFields
          reference={reference}
          receipt={receipt}
          receiptRequired={settings.receiptRequired}
          referenceError={tried ? refProblem : null}
          receiptMissing={tried && !receipt && settings.receiptRequired}
          onChange={(p) => {
            if (p.reference !== undefined) setReference(p.reference);
            if (p.receipt !== undefined) setReceipt(p.receipt);
          }}
        />
      </div>

      {error && (
        <p role="alert" className="flex gap-2 rounded-lg bg-cancelled-tint p-3 text-cancelled">
          <CircleAlert size={20} aria-hidden className="shrink-0" />
          {error}
        </p>
      )}
      <Button size="md" onClick={send} disabled={sending}>
        {sending ? "Sending…" : "Submit payment"}
      </Button>
      <p className="text-xs text-slate">Staff check the payment in GCash. It counts once they confirm it.</p>
    </Card>
  );
}
