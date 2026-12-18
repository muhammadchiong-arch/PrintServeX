"use client";

import { Paperclip, X } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/files";
import { formatPeso } from "@/lib/format";
import { checkReceipt, RECEIPT_RULES, type PaymentSettings } from "@/lib/payments";

// Shared by the order form (Step 4) and the tracking page (paying the balance or sending again).

// The shop's GCash QR code (Settings → Payment) and how to pay exactly `amount`
export function GcashQrPanel({ settings, amount, payer = "your" }: { settings: PaymentSettings; amount: number; payer?: string }) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      {settings.qrUrl && (
        // The shop's own QR code, uploaded by the admin in Settings → Payment
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={settings.qrUrl}
          alt={`GCash QR code of ${settings.accountName || "the shop"}`}
          className="mx-auto size-52 shrink-0 rounded-lg border border-border bg-white object-contain p-2 sm:mx-0"
        />
      )}
      <div className="flex min-w-0 flex-col gap-2 text-sm">
        {settings.accountName && (
          <p>
            Pay to: <b>{settings.accountName}</b>
          </p>
        )}
        <ol className="ml-5 list-decimal space-y-1 text-slate">
          <li>Open the GCash app and tap Scan.</li>
          <li>Scan this QR code.</li>
          <li>Check that the name matches{settings.accountName ? ` (${settings.accountName})` : ""}.</li>
          <li>
            Pay exactly <b className="text-navy">{formatPeso(amount)}</b>. Type {payer} phone number in the message.
          </li>
          <li>Copy the reference number from the receipt and enter it below.</li>
          <li>Take a screenshot of the receipt and upload it.</li>
        </ol>
        {settings.instructions && <p className="text-slate">{settings.instructions}</p>}
      </div>
    </div>
  );
}

type ProofProps = {
  reference: string;
  receipt: File | null;
  receiptRequired: boolean;
  referenceError: string | null; // shown after the customer tried to continue
  receiptMissing: boolean;
  onChange: (patch: { reference?: string; receipt?: File | null }) => void;
};

// GCash reference number + receipt screenshot (JPG/PNG, checked again on the server)
export function GcashProofFields({ reference, receipt, receiptRequired, referenceError, receiptMissing, onChange }: ProofProps) {
  const receiptError = receipt ? checkReceipt(receipt) : null;
  return (
    <>
      <Input
        size="md"
        label="GCash reference number"
        required
        inputMode="numeric"
        autoComplete="off"
        maxLength={40}
        placeholder="13-digit number from your GCash receipt"
        value={reference}
        onChange={(e) => onChange({ reference: e.target.value })}
        error={referenceError ?? undefined}
      />

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          Payment screenshot {receiptRequired ? "" : <span className="font-normal text-slate">(optional)</span>}
        </span>
        {receipt ? (
          <div className={cn("flex items-center gap-3 rounded-lg border px-3 py-2 text-sm", receiptError ? "border-cancelled" : "border-border")}>
            <Paperclip size={18} aria-hidden className="shrink-0 text-slate" />
            <span className="min-w-0 flex-1 truncate font-medium">{receipt.name}</span>
            <span className="shrink-0 text-slate">{formatFileSize(receipt.size)}</span>
            <button
              type="button"
              onClick={() => onChange({ receipt: null })}
              aria-label={`Remove ${receipt.name}`}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg text-slate hover:bg-cancelled-tint hover:text-cancelled"
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        ) : (
          <label
            className={cn(
              "flex min-h-11 cursor-pointer flex-wrap items-center gap-2 self-start rounded-lg border border-dashed px-3 py-2 text-sm font-semibold text-blue transition-colors duration-150 hover:bg-blue-tint has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue",
              receiptMissing ? "border-cancelled" : "border-[#b9c6da]",
            )}
          >
            <input
              type="file"
              accept=".jpg,.jpeg,.png,image/jpeg,image/png"
              className="sr-only"
              onChange={(e) => {
                onChange({ receipt: e.target.files?.[0] ?? null });
                e.target.value = "";
              }}
            />
            <Paperclip size={16} aria-hidden />
            Upload the screenshot
            <span className="font-normal text-slate">· JPG or PNG, up to {RECEIPT_RULES.maxMb} MB</span>
          </label>
        )}
        {receiptError && <p className="text-xs text-cancelled">{receiptError}</p>}
        {receiptMissing && !receipt && <p className="text-xs text-cancelled">Upload a screenshot of your GCash receipt.</p>}
      </div>
    </>
  );
}

// "Order total / Required downpayment / Amount to pay / Remaining balance" rows
export function AmountRow({ label, value, strong, hint }: { label: string; value: string; strong?: boolean; hint?: string }) {
  return (
    <div className={cn("flex justify-between gap-3", strong && "text-base font-semibold")}>
      <span className={strong ? undefined : "text-slate"}>
        {label}
        {hint && <span className="block text-xs font-normal text-slate">{hint}</span>}
      </span>
      <span className="tabular shrink-0 text-right">{value}</span>
    </div>
  );
}
