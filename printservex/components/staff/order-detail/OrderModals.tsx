"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Textarea } from "@/components/ui/Textarea";
import { formatPeso } from "@/lib/format";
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
  onClose,
  onConfirm,
}: {
  open: boolean;
  orderRef: string;
  total: number; // final price, or the estimate
  paid: number; // received before pickup (downpayments, confirmed online payment)
  onClose: () => void;
  onConfirm: (method: PaymentMethod) => void;
}) {
  // Business rule: completing collects the balance only (total − what was already paid)
  const amountDue = Math.max(0, Math.round((total - paid) * 100) / 100);
  const fullyPaid = amountDue === 0;
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [received, setReceived] = useState("");
  const receivedNum = Number(received || amountDue);
  const short = !fullyPaid && method === "cash" && receivedNum < amountDue;
  const change = method === "cash" && !short ? receivedNum - amountDue : 0;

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
            disabled={short}
            onClick={() => {
              onConfirm(method);
              setReceived("");
            }}
          >
            {fullyPaid ? "Complete order" : <>Record {formatPeso(amountDue)} &amp; complete</>}
          </Button>
        </>
      }
    >
      {fullyPaid ? (
        <p className="text-sm">Fully paid ({formatPeso(paid)}). Nothing to collect: hand over the order.</p>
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
            <p className="text-sm text-slate">Check the payment confirmation (GCash, Maya or bank transfer) on the customer&apos;s phone before confirming.</p>
          )}
        </>
      )}
    </Modal>
  );
}

// Downpayment or any later payment. Business rule: any amount from ₱0.01 up to the balance
// (no minimum downpayment); the server checks it again. Online payments need their reference number.
export function RecordPaymentModal({
  open,
  orderRef,
  balance,
  onClose,
  onSave,
}: {
  open: boolean;
  orderRef: string;
  balance: number;
  onClose: () => void;
  onSave: (amount: number, method: PaymentMethod, reference: string, note: string) => Promise<boolean>;
}) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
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
    setMethod("cash");
    setReference("");
    setNote("");
    setTried(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={`Record a payment for ${orderRef}`}
      description={`Balance: ${formatPeso(balance)}. A downpayment can be any amount up to the balance.`}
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
              if (amountError || refError) return;
              setSaving(true);
              const saved = await onSave(Math.round(value * 100) / 100, method, method === "gcash" ? cleanRef : "", note.trim());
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
      <SegmentedControl
        label="Paid with"
        value={method}
        onChange={setMethod}
        options={[
          { value: "cash", label: "Cash" },
          { value: "gcash", label: PAYMENT_LABELS.gcash },
        ]}
      />
      {method === "gcash" && (
        <Input size="md" label="Reference number" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 1234 567 890 123" error={tried ? refError : undefined} />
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
