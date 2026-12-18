"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Textarea } from "@/components/ui/Textarea";
import { formatPeso } from "@/lib/format";
import { checkReceipt } from "@/lib/payments";
import { PAYMENT_LABELS, type PaymentMethod } from "@/lib/orders";

// Business rule: cancelling always needs a reason; the customer sees it on their status page
// paid: money already received for this order (downpayment or online payment), or null
export function CancelModal({
  open,
  orderRef,
  paid = null,
  onClose,
  onConfirm,
}: {
  open: boolean;
  orderRef: string;
  paid?: number | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const missing = tried && !reason.trim();

  const close = () => {
    setReason("");
    setTried(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={`Cancel ${orderRef}?`}
      description="The customer sees this reason on their status page. This can't be undone."
      footer={
        <>
          <Button size="md" variant="secondary" onClick={close}>
            Keep order
          </Button>
          <Button
            size="md"
            variant="danger"
            onClick={() => {
              setTried(true);
              if (reason.trim()) {
                onConfirm(reason.trim());
                close();
              }
            }}
          >
            Cancel order
          </Button>
        </>
      }
    >
      {paid !== null && paid > 0 && (
        <p className="rounded-lg bg-pending-tint px-3 py-2 text-sm">
          The customer already paid {formatPeso(paid)} for this order. Return the money to the customer: refunds aren&apos;t done in the system.
        </p>
      )}
      <Textarea
        label="Reason"
        required
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="e.g. Files are password protected"
        error={missing ? "Enter a reason to cancel this order." : undefined}
      />
    </Modal>
  );
}

// Business rule: a rejected GCash payment needs a reason; the customer sees it and pays at pickup
export function RejectPaymentModal({ open, orderRef, onClose, onConfirm }: { open: boolean; orderRef: string; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const missing = tried && !reason.trim();

  const close = () => {
    setReason("");
    setTried(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={`Reject the GCash payment for ${orderRef}?`}
      description="Only reject if you can't find this payment in the shop's GCash app. The customer sees the reason and pays at pickup."
      footer={
        <>
          <Button size="md" variant="secondary" onClick={close}>
            Keep checking
          </Button>
          <Button
            size="md"
            variant="danger"
            onClick={() => {
              setTried(true);
              if (reason.trim()) {
                onConfirm(reason.trim());
                close();
              }
            }}
          >
            Reject payment
          </Button>
        </>
      }
    >
      <Textarea
        label="Reason"
        required
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="e.g. No payment found with this reference number"
        error={missing ? "Enter a reason so the customer knows what to do." : undefined}
      />
    </Modal>
  );
}

// Business rule: "Record payment & complete" is the only way to complete an order
export function PaymentModal({
  open,
  orderRef,
  total,
  paid,
  gcashOnly,
  onClose,
  onConfirm,
}: {
  open: boolean;
  orderRef: string;
  total: number; // final price, or the estimate
  paid: number; // received before pickup (downpayments, confirmed online payment)
  gcashOnly: boolean; // online order (supabase/016+): the balance is paid by GCash on the tracking page
  onClose: () => void;
  onConfirm: (method: PaymentMethod, reference: string) => void;
}) {
  // Business rule: completing collects the balance only (total − what was already paid)
  const amountDue = Math.max(0, Math.round((total - paid) * 100) / 100);
  const fullyPaid = amountDue === 0;
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [received, setReceived] = useState("");
  const receivedNum = Number(received || amountDue);
  const short = !fullyPaid && method === "cash" && receivedNum < amountDue;
  const change = method === "cash" && !short ? receivedNum - amountDue : 0;
  const [reference, setReference] = useState("");
  const cleanRef = reference.replace(/[\s-]+/g, "").toUpperCase();
  const refMissing = !fullyPaid && method === "gcash" && !/^[A-Z0-9]{8,30}$/.test(cleanRef);
  const blocked = !fullyPaid && gcashOnly;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={fullyPaid ? `Complete ${orderRef}` : `Collect the balance for ${orderRef}`}
      description={paid > 0 ? `Total ${formatPeso(total)} · already paid ${formatPeso(paid)} · balance ${formatPeso(amountDue)}` : `Amount due: ${formatPeso(amountDue)}`}
      footer={
        <>
          <Button size="md" variant="secondary" onClick={onClose}>
            Not yet
          </Button>
          <Button
            size="md"
            disabled={short || refMissing || blocked}
            onClick={() => {
              onConfirm(method, method === "gcash" ? cleanRef : "");
              setReceived("");
              setReference("");
            }}
          >
            {fullyPaid ? "Complete order" : <>Record {formatPeso(amountDue)} &amp; complete</>}
          </Button>
        </>
      }
    >
      {fullyPaid ? (
        <p className="text-sm">Fully paid ({formatPeso(paid)}). Nothing to collect: hand over the order.</p>
      ) : blocked ? (
        <p className="rounded-lg bg-pending-tint p-3 text-sm">
          This is an online order, paid by GCash only. The customer pays the {formatPeso(amountDue)} balance on the tracking page; an admin confirms it,
          then you can complete the order.
        </p>
      ) : (
        <>
          <SegmentedControl
            label="Paid with"
            value={method}
            onChange={setMethod}
            options={[
              { value: "cash", label: "Cash" },
              { value: "gcash", label: PAYMENT_LABELS.gcash },
            ]}
          />
          {method === "cash" && (
            <div className="flex items-end gap-4">
              <div className="w-40">
                <Input
                  size="md"
                  label="Cash received (₱)"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={received}
                  placeholder={amountDue.toFixed(2)}
                  onChange={(e) => setReceived(e.target.value)}
                  error={short ? "Less than the amount due" : undefined}
                />
              </div>
              {!short && (
                <p className="pb-2 text-sm">
                  Change: <b className="tabular">{formatPeso(change)}</b>
                </p>
              )}
            </div>
          )}
          {method === "gcash" && (
            <>
              <p className="text-sm text-slate">Check the GCash confirmation on the customer&apos;s phone before confirming.</p>
              <Input
                size="md"
                label="GCash reference number"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="e.g. 1234 567 890 123"
                error={reference && refMissing ? "Enter the full reference number." : undefined}
              />
            </>
          )}
        </>
      )}
    </Modal>
  );
}

// Any later payment at the counter (the first one is taken when a walk-in is created). Business rule:
// any amount up to the balance; the server checks it again. GCash needs its reference number; a screenshot
// is optional. Online orders: GCash only, and only an admin records it (supabase/017).
export function RecordPaymentModal({
  open,
  orderRef,
  balance,
  cashAllowed,
  onClose,
  onSave,
}: {
  open: boolean;
  orderRef: string;
  balance: number;
  cashAllowed: boolean; // false for online orders (GCash only)
  onClose: () => void;
  onSave: (amount: number, method: PaymentMethod, reference: string, note: string, receipt: File | null) => Promise<boolean>;
}) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>(cashAllowed ? "cash" : "gcash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const receiptError = method === "gcash" && receipt ? checkReceipt(receipt) : null;
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);

  const value = Number(amount);
  const amountError =
    amount.trim() === "" || !Number.isFinite(value) || value <= 0
      ? "Enter an amount more than ₱0."
      : Math.round(value * 100) / 100 > balance
        ? `The balance is only ${formatPeso(balance)}.`
        : undefined;
  const cleanRef = reference.replace(/[\s-]+/g, "").toUpperCase();
  const refError = method === "gcash" && !/^[A-Z0-9]{8,30}$/.test(cleanRef) ? "Enter the reference number from the payment confirmation." : undefined;

  const close = () => {
    setAmount("");
    setMethod(cashAllowed ? "cash" : "gcash");
    setReference("");
    setNote("");
    setReceipt(null);
    setTried(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={`Record a payment for ${orderRef}`}
      description={`Balance: ${formatPeso(balance)}. Record any amount up to the balance; a receipt is made for each payment.`}
      footer={
        <>
          <Button size="md" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button
            size="md"
            disabled={saving}
            onClick={async () => {
              setTried(true);
              if (amountError || refError || receiptError) return;
              setSaving(true);
              const saved = await onSave(Math.round(value * 100) / 100, method, method === "gcash" ? cleanRef : "", note.trim(), method === "gcash" ? receipt : null);
              setSaving(false);
              if (saved) close();
            }}
          >
            {saving ? "Saving…" : "Record payment"}
          </Button>
        </>
      }
    >
      <div className="flex items-end gap-3">
        <div className="w-44">
          <Input
            size="md"
            label="Amount received (₱)"
            type="number"
            inputMode="decimal"
            min={0.01}
            max={balance}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={tried ? amountError : undefined}
          />
        </div>
        <Button size="md" variant="ghost" onClick={() => setAmount(balance.toFixed(2))}>
          Full balance
        </Button>
      </div>
      {cashAllowed ? (
        <SegmentedControl
          label="Paid with"
          value={method}
          onChange={setMethod}
          options={[
            { value: "cash", label: "Cash" },
            { value: "gcash", label: PAYMENT_LABELS.gcash },
          ]}
        />
      ) : (
        <p className="text-sm text-slate">Online order: GCash only.</p>
      )}
      {method === "gcash" && (
        <>
          <Input size="md" label="GCash reference number" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 1234 567 890 123" error={tried ? refError : undefined} />
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">
              Screenshot <span className="font-normal text-slate">(optional)</span>
            </span>
            {receipt ? (
              <div className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{receipt.name}</span>
                <Button size="md" variant="ghost" onClick={() => setReceipt(null)}>
                  Remove
                </Button>
              </div>
            ) : (
              <input
                type="file"
                accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                aria-label="GCash screenshot"
                className="text-sm"
                onChange={(e) => {
                  setReceipt(e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
              />
            )}
            {receiptError && <p className="text-xs text-cancelled">{receiptError}</p>}
          </div>
        </>
      )}
      <Input size="md" label="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Downpayment for tarpaulin" />
    </Modal>
  );
}

// Asking the customer for a corrected design. The note shows on their tracking page.
export function DesignRevisionModal({ open, orderRef, onClose, onSave }: { open: boolean; orderRef: string; onClose: () => void; onSave: (note: string) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const error = note.trim().length < 5 ? "Tell the customer what to change." : undefined;
  const close = () => {
    setNote("");
    setTried(false);
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={`Request a revision for ${orderRef}?`}
      description="The customer sees this note on their tracking page. Printing stays blocked until you approve a design."
      footer={
        <>
          <Button size="md" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button
            size="md"
            disabled={saving}
            onClick={async () => {
              setTried(true);
              if (error) return;
              setSaving(true);
              const saved = await onSave(note.trim());
              setSaving(false);
              if (saved) close();
            }}
          >
            {saving ? "Saving…" : "Request revision"}
          </Button>
        </>
      }
    >
      <Textarea
        label="What should the customer change?"
        required
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
        placeholder="e.g. The photo is blurry at 4 × 6 ft. Please send a bigger file (at least 2400 px wide)."
        error={tried ? error : undefined}
      />
    </Modal>
  );
}
