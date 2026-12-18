"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleX, Clock, Download, Eye, FileQuestion, Lock, PackageCheck, Printer, TriangleAlert, Wallet, X, type LucideIcon } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { contentTypeFor, extensionOf, isImage, ORDER_FILES_BUCKET } from "@/lib/files";
import { formatDate, formatDateTime, formatPeso, formatPhone, formatTime } from "@/lib/format";
import { materialNeeds, type MaterialNeed } from "@/lib/inventory-needs";
import { amountDue, balanceDue, downpaymentMissing, isGcashOnly, requiredDownpaymentOf, paymentStatusOf, DESIGN_LABELS, paidSoFar, canCancel, estimatedTotal, isQuote, itemAddOns, itemPrinting, itemTotal, laminationLabel, laminationLine, NEXT_STATUS, PAYMENT_LABELS, quoteCount, type Order, type OrderItem } from "@/lib/orders";
import { areaSqFt, BACKGROUND_LABELS, sizeText } from "@/lib/services";
import { downpaymentText, METHOD_LABELS, PAYMENT_STATUS_LABELS, receiptNo } from "@/lib/payments";
import { getFileLink, getReceiptLink, prepareStaffReceipt } from "@/lib/staff-actions";
import { supabase } from "@/lib/supabase";
import { STATUS_LABELS, type OrderStatus } from "@/lib/status";
import { BackLink, CardLabel } from "../parts";
import { useStaff } from "../StaffStore";
import { CancelModal, DesignRevisionModal, PaymentModal, RecordPaymentModal, RejectPaymentModal } from "./OrderModals";

const card = "flex flex-col rounded-xl bg-surface px-5 py-4 text-sm shadow-card";

const HISTORY_ICON: Record<OrderStatus, { icon: LucideIcon; className: string }> = {
  pending: { icon: Clock, className: "bg-pending-tint text-pending" },
  processing: { icon: Printer, className: "bg-processing-tint text-processing" },
  ready: { icon: PackageCheck, className: "bg-ready-tint text-ready" },
  completed: { icon: CircleCheck, className: "bg-completed-tint text-completed" },
  cancelled: { icon: CircleX, className: "bg-cancelled-tint text-cancelled" },
};

// S4
export function OrderDetail({ orderRef }: { orderRef: string }) {
  const staff = useStaff();
  const toast = useToast();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [busy, setBusy] = useState(false); // a change is being saved

  const order = staff.orders.find((o) => o.ref === orderRef);
  if (!order) {
    return (
      <>
        <BackLink href="/staff/orders">Orders</BackLink>
        <div className="rounded-xl bg-surface shadow-card">
          <EmptyState icon={FileQuestion} title="Order not found" text={`There is no order ${orderRef}. Check the reference number.`} />
        </div>
      </>
    );
  }

  const next = NEXT_STATUS[order.status];
  const closed = order.status === "completed" || order.status === "cancelled";
  const pastOrders = staff.orders.filter((o) => o.customer.phone === order.customer.phone && o.ref !== order.ref).length;
  // Business rule: printing can only start when the linked paper / lamination film is in stock.
  // The database checks this again and takes the stock when printing starts (011_inventory_links.sql).
  const needs = order.status === "pending" ? materialNeeds(order, staff.inventory) : [];
  const short = needs.filter((n) => n.state === "short");
  const blocked = next === "processing" && short.length > 0;
  // Business rule: a GCash payment waiting to be checked is confirmed or rejected before completing
  const paymentPending = next === "completed" && order.paymentInfo?.status === "pending_verification";
  // Money already received (downpayments, confirmed online payment). Before 015 there is no
  // payment history, so a confirmed GCash payment is the only money received before pickup.
  const paidOnline = order.paymentInfo?.status === "paid" && order.paymentInfo.amount !== null ? order.paymentInfo.amount : null;
  const paidBefore = order.payments ? paidSoFar(order) : (paidOnline ?? 0);
  // Business rule: printing can't start until the customer's large-format / design file is approved
  const designBlocked = next === "processing" && order.design !== undefined && order.design.status !== "approved";
  // Business rule (016): an online order starts printing only after the required downpayment is confirmed
  const downpaymentBlocked =
    next === "processing" && order.downpayment !== undefined && (requiredDownpaymentOf(order) === null || downpaymentMissing(order) > 0);

  const advance = async () => {
    if (next === "completed") return setPayOpen(true);
    if (next !== "processing" && next !== "ready") return;
    setBusy(true);
    const saved = await staff.setStatus(order.ref, next);
    setBusy(false);
    if (saved) {
      toast({
        message: next === "ready" ? "Marked Ready for Pickup. Customer status page updated." : `Status updated to ${STATUS_LABELS[next]}.`,
      });
    }
  };

  // Business rule: show ONLY the next valid action for the current status
  const primaryLabel = { processing: "Start processing", ready: "Mark ready for pickup", completed: "Record payment & complete" } as const;
  const PrimaryIcon = next === "processing" ? Printer : next === "ready" ? PackageCheck : Wallet;

  return (
    <>
      <BackLink href="/staff/orders">Orders</BackLink>

      <div className="flex flex-wrap items-center gap-3">
        <h1 className="tabular text-2xl">{order.ref}</h1>
        <StatusBadge status={order.status} />
        <span className="text-sm text-slate">
          {order.source === "online" ? "Online" : "Walk-in"} · {formatDate(order.createdAt)}, {formatTime(order.createdAt)}
        </span>
        <div className="ml-auto flex gap-2">
          {canCancel(order.status) && (
            <Button size="md" variant="dangerOutline" disabled={busy} onClick={() => setCancelOpen(true)}>
              <X size={16} aria-hidden />
              Cancel
            </Button>
          )}
          {next && next !== "cancelled" && (
            <Button size="md" disabled={busy || blocked || paymentPending || designBlocked || downpaymentBlocked} onClick={advance}>
              <PrimaryIcon size={16} aria-hidden />
              {primaryLabel[next as keyof typeof primaryLabel]}
            </Button>
          )}
          {closed && (
            <span className="flex items-center gap-1.5 text-sm text-slate">
              <Lock size={16} aria-hidden />
              This order is closed. No further actions.
            </span>
          )}
        </div>
      </div>

      {blocked && (
        <p role="alert" className="flex items-start gap-2 rounded-lg bg-cancelled-tint p-3 text-sm text-cancelled">
          <TriangleAlert size={20} aria-hidden className="shrink-0" />
          <span>
            <span className="font-semibold">Out of stock.</span>{" "}
            {short.map((n) => `${n.label} needs ${n.need} ${n.item?.unit ?? ""}, has ${n.item?.qty ?? 0}`).join("; ")}. This order can&apos;t start
            until it is restocked (Inventory → Stock in), or cancel the order.
          </span>
        </p>
      )}

      {downpaymentBlocked && (
        <p role="alert" className="flex items-start gap-2 rounded-lg bg-pending-tint p-3 text-sm">
          <TriangleAlert size={20} aria-hidden className="shrink-0" />
          <span>
            {requiredDownpaymentOf(order) === null ? (
              <>
                <span className="font-semibold">Set the final price first.</span> The customer then pays the downpayment by GCash on the tracking page.
              </>
            ) : (
              <>
                <span className="font-semibold">Downpayment not confirmed yet.</span> {formatPeso(downpaymentMissing(order))} of the required{" "}
                {formatPeso(requiredDownpaymentOf(order) ?? 0)} is still missing. Confirm the customer&apos;s GCash payment in the Price card.
              </>
            )}
          </span>
        </p>
      )}

      {designBlocked && (
        <p role="alert" className="flex items-start gap-2 rounded-lg bg-pending-tint p-3 text-sm">
          <TriangleAlert size={20} aria-hidden className="shrink-0" />
          <span>
            <span className="font-semibold">{order.design?.status === "revision" ? "Waiting for a corrected design." : "Check the design first."}</span> Approve it
            in the Design card before printing.
          </span>
        </p>
      )}

      {paymentPending && (
        <p role="alert" className="flex items-start gap-2 rounded-lg bg-pending-tint p-3 text-sm">
          <TriangleAlert size={20} aria-hidden className="shrink-0" />
          <span>
            <span className="font-semibold">GCash payment not checked yet.</span> Confirm or reject it in the Price card before completing the order.
          </span>
        </p>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex flex-col gap-4">
          {order.items.map((i, index) => (
            <ItemCard key={`${index}-${i.fileName ?? i.serviceName}`} item={i} orderRef={order.ref} position={index + 1} />
          ))}
        </div>

        <div className="flex flex-col gap-4">
          <section className={cn(card, "gap-1.5")}>
            <CardLabel>Customer</CardLabel>
            <span className="text-[15px] font-semibold">{order.customer.name}</span>
            <span className="tabular">{formatPhone(order.customer.phone)}</span>
            <span className="text-slate">
              {order.customer.email ?? "No email given"} ·{" "}
              <Link href={`/staff/customers?phone=${order.customer.phone}`} className="text-blue hover:underline">
                {pastOrders} past {pastOrders === 1 ? "order" : "orders"}
              </Link>
            </span>
          </section>

          {needs.length > 0 && <MaterialsCard needs={needs} />}

          {order.design && <DesignCard order={order} />}

          <PriceCard order={order} locked={closed} />

          <PaymentsCard order={order} />

          <section className={cn(card, "gap-3")}>
            <CardLabel>Status history</CardLabel>
            <ol className="flex flex-col gap-3">
              {[...order.history].reverse().map((h) => {
                const { icon: Icon, className } = HISTORY_ICON[h.status];
                return (
                  <li key={`${h.status}-${h.at}`} className="flex gap-2.5">
                    <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full", className)}>
                      <Icon size={12} aria-hidden />
                    </span>
                    <div className="flex flex-col">
                      <span className="font-semibold">{STATUS_LABELS[h.status]}</span>
                      <span className="text-xs text-slate">
                        {formatDateTime(h.at)} · {h.note ? `${h.note} · ` : ""}
                        {h.by}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          <RemarksCard order={order} />
        </div>
      </div>

      <CancelModal
        open={cancelOpen}
        orderRef={order.ref}
        paid={paidBefore}
        onClose={() => setCancelOpen(false)}
        onConfirm={async (reason) => {
          setBusy(true);
          if (await staff.cancelOrder(order.ref, reason)) toast({ message: `${order.ref} cancelled.` });
          setBusy(false);
        }}
      />
      <PaymentModal
        open={payOpen}
        orderRef={order.ref}
        total={amountDue(order)}
        paid={paidBefore}
        gcashOnly={isGcashOnly(order)}
        onClose={() => setPayOpen(false)}
        onConfirm={async (method, reference) => {
          setPayOpen(false);
          setBusy(true);
          // The server works out the balance from the order and its payments
          const balance = Math.max(0, Math.round((amountDue(order) - paidBefore) * 100) / 100);
          if (await staff.completeOrder(order.ref, method, reference)) {
            toast({
              message:
                balance === 0
                  ? `Order completed. Fully paid (${formatPeso(paidBefore)}).`
                  : `Payment of ${formatPeso(balance)} (${PAYMENT_LABELS[method]}) recorded. Order completed.`,
            });
          }
          setBusy(false);
        }}
      />
    </>
  );
}

// What this order takes from inventory when printing starts (Pending orders only)
// Large-format / design file check (supabase/015). Approve = printing can start.
function DesignCard({ order }: { order: Order }) {
  const staff = useStaff();
  const toast = useToast();
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const design = order.design!;
  const canReview = order.status === "pending";
  const tone = { pending: "bg-pending-tint text-pending", approved: "bg-completed-tint text-completed", revision: "bg-cancelled-tint text-cancelled" }[design.status];
  const Icon = design.status === "approved" ? CircleCheck : design.status === "revision" ? CircleX : Clock;

  const approve = async () => {
    setSaving(true);
    if (await staff.reviewDesign(order.ref, true, "")) toast({ message: "Design approved. Printing can start." });
    setSaving(false);
  };

  return (
    <section className={cn(card, "gap-2")}>
      <CardLabel>Design</CardLabel>
      <span className={cn("inline-flex items-center gap-1.5 self-start rounded-full py-0.5 pl-2 pr-2.5 text-xs font-semibold", tone)}>
        <Icon size={12} aria-hidden />
        {DESIGN_LABELS[design.status]}
      </span>
      {design.status === "revision" && design.note && <p className="rounded-lg bg-bg px-3 py-2">Asked the customer: {design.note}</p>}
      {design.reviewedBy && design.reviewedAt && (
        <p className="text-xs text-slate">
          {formatDateTime(design.reviewedAt)} · {design.reviewedBy}
        </p>
      )}
      <p className="text-xs text-slate">Open the file on the left. Check the size, resolution and text before printing.</p>
      {canReview && (
        <div className="flex flex-wrap gap-2">
          {design.status !== "approved" && (
            <Button size="md" disabled={saving} onClick={approve}>
              <CircleCheck size={16} aria-hidden />
              Approve design
            </Button>
          )}
          <Button size="md" variant="secondary" disabled={saving} onClick={() => setRevisionOpen(true)}>
            Request revision
          </Button>
        </div>
      )}
      <DesignRevisionModal
        open={revisionOpen}
        orderRef={order.ref}
        onClose={() => setRevisionOpen(false)}
        onSave={async (note) => {
          const saved = await staff.reviewDesign(order.ref, false, note);
          if (saved) toast({ message: "Revision requested. The customer sees your note on their tracking page." });
          return saved;
        }}
      />
    </section>
  );
}

// Total, money received, balance and every payment (supabase/015).
// Business rule: payment status is separate from the order status.
function PaymentsCard({ order }: { order: Order }) {
  const staff = useStaff();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  if (!order.payments) return null; // 015 not run yet: the Price card shows the payment as before
  const total = amountDue(order);
  const paid = paidSoFar(order);
  const balance = balanceDue(order);
  const status = paymentStatusOf(order);
  // A balance needs a known total, and a waiting online payment must be checked first
  const priceUnknown = quoteCount(order) > 0 && !order.final;
  const open_ = !["completed", "cancelled"].includes(order.status) && balance > 0 && status !== "pending_verification" && !priceUnknown;
  // Business rule (017): online orders are paid by GCash on the tracking page; only an admin may record one here
  const gcashOnly = isGcashOnly(order);
  const canRecord = open_ && (!gcashOnly || staff.isAdmin);

  return (
    <section className={cn(card, "gap-2")}>
      <div className="flex items-center justify-between">
        <CardLabel>Payments</CardLabel>
        <span className="rounded-full bg-bg px-2 py-0.5 text-xs font-semibold">{PAYMENT_STATUS_LABELS[status]}</span>
      </div>
      <div className="flex justify-between">
        <span className="text-slate">Order total</span>
        <span className="tabular">{formatPeso(total)}</span>
      </div>
      <div className="flex justify-between">
        <span className="text-slate">Paid so far</span>
        <span className="tabular">{formatPeso(paid)}</span>
      </div>
      {order.downpayment && (
        <div className="flex justify-between gap-3">
          <span className="text-slate">
            Required downpayment
            <span className="block text-xs">{downpaymentText(order.downpayment)}</span>
          </span>
          <span className="tabular text-right">
            {requiredDownpaymentOf(order) === null ? "After the final price" : formatPeso(requiredDownpaymentOf(order) ?? 0)}
            {requiredDownpaymentOf(order) !== null && (
              <span className={cn("block text-xs font-semibold", downpaymentMissing(order) > 0 ? "text-pending" : "text-completed")}>
                {downpaymentMissing(order) > 0 ? `${formatPeso(downpaymentMissing(order))} missing` : "Met"}
              </span>
            )}
          </span>
        </div>
      )}
      <div className="flex justify-between border-t border-border pt-2 font-semibold">
        <span>Balance</span>
        <span className="tabular">{formatPeso(balance)}</span>
      </div>

      {order.payments.length > 0 && (
        <ol className="flex flex-col gap-2 border-t border-border pt-2">
          {order.payments.map((p) => (
            <li key={p.id} className="flex justify-between gap-3">
              <div className="flex flex-col">
                <span className="font-medium">
                  {formatPeso(p.amount)} · {PAYMENT_LABELS[p.method]}
                  {p.reference && <span className="font-normal text-slate"> · ref {p.reference}</span>}
                </span>
                <span className="text-xs text-slate">
                  {formatDateTime(p.at)} · {p.source === "online" ? `confirmed by ${p.by}` : p.by}
                  {p.note && ` · ${p.note}`}
                </span>
              </div>
              <div className="flex shrink-0 items-start">
                {p.hasReceipt && <ReceiptButton orderRef={order.ref} paymentId={p.id} compact />}
                <Link
                  href={`/staff/print/receipt/${order.ref}?payment=${p.id}`}
                  target="_blank"
                  aria-label={`Print receipt ${receiptNo(p.id)}`}
                  title={`Receipt ${receiptNo(p.id)}`}
                  className={buttonClasses("ghost", "md")}
                >
                  <Printer size={16} aria-hidden />
                </Link>
              </div>
            </li>
          ))}
        </ol>
      )}

      {priceUnknown && balance > 0 && order.status !== "cancelled" && <p className="text-xs text-slate">Set the final price first, so the balance is known.</p>}
      <div className="flex flex-wrap gap-2">
        {canRecord && (
          <Button size="md" variant="secondary" onClick={() => setOpen(true)}>
            <Wallet size={16} aria-hidden />
            Record payment
          </Button>
        )}
        {order.payments.length > 0 && (
          <Link href={`/staff/print/receipt/${order.ref}`} target="_blank" className={buttonClasses("ghost", "md")}>
            <Printer size={16} aria-hidden />
            Statement
          </Link>
        )}
      </div>
      {open_ && gcashOnly && (
        <p className="text-xs text-slate">Online order: the customer pays the balance by GCash on the tracking page, and an admin confirms it.</p>
      )}
      <RecordPaymentModal
        open={open}
        orderRef={order.ref}
        balance={balance}
        onClose={() => setOpen(false)}
        cashAllowed={!gcashOnly}
        onSave={async (amount, method, reference, note, receipt) => {
          let receiptPath: string | null = null;
          if (receipt) {
            const uploaded = await uploadStaffReceipt(receipt);
            if (!uploaded.ok) {
              toast({ kind: "error", message: uploaded.error });
              return false;
            }
            receiptPath = uploaded.path;
          }
          const saved = await staff.recordPayment(order.ref, amount, method, reference, note, receiptPath, receipt?.name ?? null);
          if (saved) toast({ message: `${formatPeso(amount)} recorded. Balance ${formatPeso(Math.max(0, Math.round((balance - amount) * 100) / 100))}.` });
          return saved;
        }}
      />
    </section>
  );
}

// Uploads a GCash screenshot for a payment staff record (straight to the private bucket)
async function uploadStaffReceipt(file: File): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  try {
    const ticket = await prepareStaffReceipt(file.name, file.size);
    if (!ticket.ok) return ticket;
    const { error } = await supabase.storage.from(ORDER_FILES_BUCKET).uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: contentTypeFor(file.name) });
    if (error) return { ok: false, error: "The screenshot couldn't be uploaded. Check your connection and try again." };
    return { ok: true, path: ticket.path };
  } catch {
    return { ok: false, error: "We couldn't reach the server. Check your connection and try again." };
  }
}

function MaterialsCard({ needs }: { needs: MaterialNeed[] }) {
  return (
    <section className={cn(card, "gap-2")}>
      <CardLabel>Materials</CardLabel>
      {needs.map((n) => (
        <div key={n.label} className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            {n.item ? (
              <Link href={`/staff/inventory/${n.item.id}`} className="text-blue hover:underline">
                {n.label}
              </Link>
            ) : (
              n.label
            )}
            <span className="block text-xs text-slate">
              Needs {n.need} {n.item?.unit ?? ""}
              {n.item ? ` · ${n.item.qty} on hand` : ""}
            </span>
          </span>
          {n.state === "ok" && (
            <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-completed">
              <CircleCheck size={14} aria-hidden />
              In stock
            </span>
          )}
          {n.state === "short" && (
            <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-cancelled">
              <CircleX size={14} aria-hidden />
              {n.item && n.item.qty <= 0 ? "Out of stock" : "Not enough"}
            </span>
          )}
          {n.state === "untracked" && <span className="shrink-0 text-xs text-slate">Not tracked in inventory</span>}
        </div>
      ))}
      <p className="text-xs text-slate">Taken from stock when printing starts.</p>
    </section>
  );
}

// Price breakdown with the editable final price
function PriceCard({ order, locked }: { order: Order; locked: boolean }) {
  const staff = useStaff();
  const toast = useToast();
  const estimate = estimatedTotal(order);
  const printing = order.items.reduce((s, i) => s + itemPrinting(i), 0);
  const bindingSets = order.items.filter((i) => i.binding).reduce((s, i) => s + (i.copies ?? 0), 0);
  // Document add-ons only: a photo's lamination is already in its line, counted in "Other services"
  const addOns = order.items.filter((i) => i.kind === "document").reduce((s, i) => s + itemAddOns(i), 0);
  // Non-document services with a price (binding service, photos, design, ...)
  const otherServices = order.items.filter((i) => i.kind !== "document").reduce((s, i) => s + itemTotal(i), 0);
  const toConfirm = quoteCount(order);
  // Business rule (014_payments.sql): once a GCash payment is sent, the price stays as paid
  // Business rule (015): the price can change, but not below what was paid, and not while a GCash payment waits to be checked
  const onlineLocked = order.paymentInfo?.status === "pending_verification";

  const [amount, setAmount] = useState((order.final?.amount ?? estimate).toFixed(2));
  const [note, setNote] = useState(order.final?.note ?? "");
  const [saving, setSaving] = useState(false);
  const value = Number(amount);
  const valid = amount !== "" && Number.isFinite(value) && value >= 0;
  const changed = valid && (value !== (order.final?.amount ?? estimate) || note !== (order.final?.note ?? ""));
  // Business rule: if the final price differs from the estimate, staff must say why
  const needsNote = valid && value !== estimate && !note.trim();

  return (
    <section className={cn(card, "gap-2")}>
      <CardLabel>Price</CardLabel>
      <div className="flex justify-between">
        <span className="text-slate">Printing</span>
        <span className="tabular">{formatPeso(printing)}</span>
      </div>
      {addOns > 0 && (
        <div className="flex justify-between">
          <span className="text-slate">{bindingSets > 0 ? `Add-ons (binding × ${bindingSets})` : "Add-ons"}</span>
          <span className="tabular">{formatPeso(addOns)}</span>
        </div>
      )}
      {otherServices > 0 && (
        <div className="flex justify-between">
          <span className="text-slate">Other services</span>
          <span className="tabular">{formatPeso(otherServices)}</span>
        </div>
      )}
      <div className="flex justify-between border-t border-border pt-2">
        <span>Estimated</span>
        <span className="tabular font-semibold">{formatPeso(estimate)}</span>
      </div>
      {toConfirm > 0 && !locked && (
        <p className="rounded-lg bg-pending-tint px-3 py-2 text-xs">
          {toConfirm} {toConfirm === 1 ? "item has" : "items have"} no price yet. Add {toConfirm === 1 ? "its" : "their"} cost to the final price below, with a note.
        </p>
      )}

      {onlineLocked && !locked && (
        <p className="rounded-lg bg-bg px-3 py-2 text-xs text-slate">
          A GCash payment is waiting to be checked. Confirm or reject it before changing the price.
        </p>
      )}
      {locked || onlineLocked ? (
        order.final && (
          <>
            <div className="flex justify-between font-semibold">
              <span>Final price</span>
              <span className="tabular">{formatPeso(order.final.amount)}</span>
            </div>
            {order.final.note && <p className="text-xs text-slate">Note shown to customer: {order.final.note}</p>}
          </>
        )
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!changed || needsNote || saving) return;
            setSaving(true);
            if (await staff.setFinalPrice(order.ref, Math.round(value * 100) / 100, note.trim())) {
              toast({ message: "Final price saved. The customer sees it on their status page." });
            }
            setSaving(false);
          }}
        >
          <label className="flex items-center justify-between gap-3">
            <span className="font-semibold">Final price</span>
            <span className="flex h-9 w-[140px] items-center gap-1 rounded-lg border border-border px-3 focus-within:border-blue focus-within:ring-[3px] focus-within:ring-blue/20">
              <span className="text-slate">₱</span>
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="tabular w-full bg-transparent font-semibold outline-none"
              />
            </span>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate">Note shown to customer</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. 4 blank pages not printed"
              className={cn(
                "h-9 rounded-lg border px-3 text-sm focus:border-blue focus:outline-none focus:ring-[3px] focus:ring-blue/20",
                needsNote && changed ? "border-cancelled" : "border-border",
              )}
            />
            {needsNote && changed && <span className="text-xs text-cancelled">Add a note that explains the price change.</span>}
          </label>
          {changed && (
            <Button type="submit" size="md" variant="secondary" disabled={needsNote || saving} className="self-end">
              {saving ? "Saving…" : "Save final price"}
            </Button>
          )}
        </form>
      )}

      {order.payment ? (
        <div className="flex items-center justify-between border-t border-border pt-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-completed-tint py-0.5 pl-2 pr-2.5 text-xs font-semibold text-completed">
            <CircleCheck size={12} aria-hidden />
            Paid
          </span>
          <span className="tabular">
            {PAYMENT_LABELS[order.payment.method]} · {formatPeso(order.payment.amount)}
            {order.payment.by && <span className="text-slate"> · by {order.payment.by}</span>}
          </span>
        </div>
      ) : order.paymentInfo ? (
        <OnlinePayment order={order} />
      ) : (
        order.status !== "cancelled" && (
          // Business rule: customers pay at the counter when they pick up (cash or online payment)
          <div className="flex items-center justify-between border-t border-border pt-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-pending-tint py-0.5 pl-2 pr-2.5 text-xs font-semibold text-pending">
              <Clock size={12} aria-hidden />
              Unpaid
            </span>
            <span className="text-xs text-slate">Paid at pickup</span>
          </div>
        )
      )}
    </section>
  );
}

// The payment chosen at checkout (Step 4), until the order is completed.
// Business rule: a GCash payment is only "paid" after staff find it in the shop's GCash app.
function OnlinePayment({ order }: { order: Order }) {
  const staff = useStaff();
  const toast = useToast();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const info = order.paymentInfo;
  if (!info) return null;
  const tone = { unpaid: "bg-pending-tint text-pending", partial: "bg-processing-tint text-processing", pending_verification: "bg-pending-tint text-pending", paid: "bg-completed-tint text-completed", rejected: "bg-cancelled-tint text-cancelled" }[info.status];
  const Icon = info.status === "paid" ? CircleCheck : info.status === "rejected" ? CircleX : Clock;
  const pending = info.status === "pending_verification" && order.status !== "cancelled";

  const confirm = async () => {
    setSaving(true);
    if (await staff.verifyPayment(order.ref, true, "")) toast({ message: `GCash payment of ${formatPeso(info.amount ?? 0)} confirmed.` });
    setSaving(false);
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-3">
        <span className={cn("inline-flex items-center gap-1.5 rounded-full py-0.5 pl-2 pr-2.5 text-xs font-semibold", tone)}>
          <Icon size={12} aria-hidden />
          {PAYMENT_STATUS_LABELS[info.status]}
        </span>
        <span className="text-right text-xs text-slate">
          {METHOD_LABELS[info.method]}
          {info.amount !== null && <> · {formatPeso(info.amount)}</>}
        </span>
      </div>
      {info.reference && (
        <div className="flex justify-between gap-3">
          <span className="text-slate">GCash reference</span>
          <span className="tabular font-semibold">{info.reference}</span>
        </div>
      )}
      {info.verifiedAt && (
        <p className="text-xs text-slate">
          {info.status === "rejected" ? "Rejected" : "Confirmed"} by {info.verifiedBy ?? "staff"} · {formatDateTime(info.verifiedAt)}
          {info.rejectReason && <> · {info.rejectReason}</>}
        </p>
      )}
      {info.status === "rejected" && <p className="text-xs text-slate">The customer can send it again on the tracking page, or pay at the counter.</p>}
      {info.hasReceipt && <ReceiptButton orderRef={order.ref} />}
      {info.method === "gcash" && !info.hasReceipt && info.status !== "unpaid" && <p className="text-xs text-slate">No receipt uploaded.</p>}
      {pending && !staff.isAdmin && (
        <p className="rounded-lg bg-pending-tint px-3 py-2 text-xs">Waiting for an admin to check this GCash payment in the shop&apos;s GCash app.</p>
      )}
      {pending && staff.isAdmin && (
        <>
          <p className="rounded-lg bg-pending-tint px-3 py-2 text-xs">
            Open the shop&apos;s GCash app and find reference <b>{info.reference}</b> for {formatPeso(info.amount ?? 0)}. A receipt or a number alone
            isn&apos;t proof.
          </p>
          <div className="flex flex-col gap-1 rounded-lg bg-bg px-3 py-2 text-xs">
            <div className="flex justify-between gap-3">
              <span className="text-slate">Amount sent</span>
              <span className="tabular font-semibold">{formatPeso(info.amount ?? 0)}</span>
            </div>
            {requiredDownpaymentOf(order) !== null && downpaymentMissing(order) > 0 && (
              <div className="flex justify-between gap-3">
                <span className="text-slate">Downpayment still needed</span>
                <span className="tabular">
                  {formatPeso(downpaymentMissing(order))}
                  {(info.amount ?? 0) >= downpaymentMissing(order) ? " · covered" : " · not enough"}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <span className="text-slate">Balance before this payment</span>
              <span className="tabular">{formatPeso(balanceDue(order))}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="md" variant="dangerOutline" disabled={saving} onClick={() => setRejectOpen(true)}>
              Reject
            </Button>
            <Button size="md" disabled={saving} onClick={confirm}>
              <CircleCheck size={16} aria-hidden />
              {saving ? "Saving…" : "Confirm payment"}
            </Button>
          </div>
        </>
      )}
      <RejectPaymentModal
        open={rejectOpen}
        orderRef={order.ref}
        onClose={() => setRejectOpen(false)}
        onConfirm={async (reason) => {
          setSaving(true);
          if (await staff.verifyPayment(order.ref, false, reason)) toast({ message: "Payment rejected. The customer sees the reason on the tracking page and can send it again." });
          setSaving(false);
        }}
      />
    </div>
  );
}

// The customer's GCash receipt, shown inside the site with a link that works for 5 minutes
// paymentId: the screenshot kept with a confirmed payment (016); otherwise the one waiting to be checked
function ReceiptButton({ orderRef, paymentId, compact }: { orderRef: string; paymentId?: number; compact?: boolean }) {
  const toast = useToast();
  const [url, setUrl] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    try {
      const link = await getReceiptLink(orderRef, "view", paymentId);
      if (link.ok) setUrl(link.url);
      else toast({ kind: "error", message: link.error });
    } catch {
      toast({ kind: "error", message: "We couldn't reach the server. Try again." });
    }
    setOpening(false);
  };
  return (
    <>
      <Button size="md" variant={compact ? "ghost" : "secondary"} disabled={opening} onClick={open} className="self-start" aria-label={compact ? "View screenshot" : undefined}>
        <Eye size={16} aria-hidden />
        {compact ? "" : opening ? "Opening…" : "View receipt"}
      </Button>
      <Modal wide open={url !== null} onClose={() => setUrl(null)} title={`GCash receipt · ${orderRef}`} description="The link works for 5 minutes. Check the amount, name and reference in the GCash app too.">
        {url && (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived private link, not a site image
          <img src={url} alt={`GCash receipt for ${orderRef}`} className="mx-auto max-h-[70vh] max-w-full object-contain" />
        )}
      </Modal>
    </>
  );
}

// Staff-only notes, saved when the field loses focus
function RemarksCard({ order }: { order: Order }) {
  const staff = useStaff();
  const toast = useToast();
  const [text, setText] = useState(order.remarks ?? "");
  return (
    <div className="rounded-xl bg-surface px-5 py-4 shadow-card">
      <Textarea
        label="Remarks"
        labelNote="(staff only)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={async () => {
          if (text !== (order.remarks ?? "") && (await staff.setRemarks(order.ref, text))) {
            toast({ message: "Remarks saved." });
          }
        }}
        placeholder="Notes for other staff, e.g. Customer asked to bind Ch1-2 only."
      />
    </div>
  );
}

// Opens a short-lived download link for one uploaded file (made on the server)
function DownloadButton({ orderRef, position, fileName }: { orderRef: string; position: number; fileName: string }) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  return (
    <Button
      size="md"
      variant="secondary"
      disabled={loading}
      onClick={async () => {
        setLoading(true);
        try {
          const link = await getFileLink(orderRef, position, "download");
          if (link.ok) window.location.assign(link.url);
          else toast({ kind: "error", message: link.error });
        } catch {
          toast({ kind: "error", message: "We couldn't reach the server. Try again." });
        }
        setLoading(false);
      }}
    >
      <Download size={16} aria-hidden />
      {loading ? "Opening…" : "Download"}
      <span className="sr-only"> {fileName}</span>
    </Button>
  );
}

// Which customer files the browser can show: PDF (its own viewer) and JPG/PNG. DOCX can't be shown.
type FileKind = "pdf" | "image" | "other";
const fileKindOf = (name: string): FileKind => (extensionOf(name) === "pdf" ? "pdf" : isImage(name) ? "image" : "other");
const fileTypeLabel = (name: string) => (extensionOf(name) === "jpeg" ? "JPG" : extensionOf(name).toUpperCase());

// The file box of one item: a thumbnail for photos, a PDF tile, or "no preview" for DOCX.
// "View file" opens it inside the site with a link that works for 5 minutes (staff only).
function FilePreview({ orderRef, position, fileName }: { orderRef: string; position: number; fileName: string }) {
  const toast = useToast();
  const kind = fileKindOf(fileName);
  const [thumb, setThumb] = useState<string | null>(null);
  const [viewUrl, setViewUrl] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  // Photos: load a small preview right away
  useEffect(() => {
    if (kind !== "image") return;
    let current = true;
    getFileLink(orderRef, position, "view")
      .then((link) => current && link.ok && setThumb(link.url))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [kind, orderRef, position]);

  const openViewer = async () => {
    setOpening(true);
    try {
      const link = await getFileLink(orderRef, position, "view"); // a fresh link each time
      if (link.ok) setViewUrl(link.url);
      else toast({ kind: "error", message: link.error });
    } catch {
      toast({ kind: "error", message: "We couldn't reach the server. Try again." });
    }
    setOpening(false);
  };

  const box = "flex h-[196px] flex-col items-center justify-center gap-2 rounded-lg border border-border p-2 text-center text-slate";
  return (
    <>
      {kind === "other" ? (
        <div className={cn(box, "bg-bg")}>
          <FileQuestion size={28} aria-hidden />
          <span className="font-mono text-[11px] font-semibold">{fileTypeLabel(fileName)}</span>
          <span className="text-xs">No preview for this file type. Download it to open.</span>
        </div>
      ) : (
        <button type="button" onClick={openViewer} disabled={opening} className={cn(box, "bg-bg transition-colors duration-150 hover:border-blue hover:text-blue")}>
          {kind === "image" && thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived private link, not a site image
            <img src={thumb} alt={`Preview of ${fileName}`} className="max-h-[150px] max-w-full rounded object-contain" />
          ) : (
            <span className="font-mono text-[11px] font-semibold">{fileTypeLabel(fileName)}</span>
          )}
          <span className="flex items-center gap-1 text-xs font-semibold">
            <Eye size={14} aria-hidden />
            {opening ? "Opening…" : "View file"}
          </span>
        </button>
      )}

      <Modal wide open={viewUrl !== null} onClose={() => setViewUrl(null)} title={fileName} description="The link works for 5 minutes. Close and open it again if it stops loading.">
        {viewUrl &&
          (kind === "pdf" ? (
            // The browser's own PDF viewer: pages, zoom and scrolling
            <iframe src={viewUrl} title={fileName} className="h-[70vh] w-full rounded-lg border border-border" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived private link, not a site image
            <img src={viewUrl} alt={fileName} className="mx-auto max-h-[70vh] max-w-full object-contain" />
          ))}
      </Modal>
    </>
  );
}

// One line of the order: the service, its options and its file (if any)
function ItemCard({ item: i, orderRef, position }: { item: OrderItem; orderRef: string; position: number }) {
  const d = i.details ?? {};
  const area = i.kind === "large_format" ? areaSqFt(d) : null;
  const fields: [string, string][] = (() => {
    switch (i.kind) {
      case "document": {
        // Lamination: size, price per sheet × sheets = subtotal, as saved with the order
        const lam = laminationLine(i);
        return [
          ["Paper size", i.size ?? "—"],
          ["Paper type", i.paper ?? "—"],
          ["Print", i.color ? "Color" : "B&W"],
          ["Pages", String(i.pages ?? "—")],
          ["Copies", String(i.copies ?? "—")],
          ["Sides", d.sides === "double" ? "Double" : "Single"],
          ["Add-ons", [i.binding && "Binding", i.lamination && laminationLabel(i)].filter(Boolean).join(", ") || "None"],
          ...(lam ? [["Lamination", `${lam.size} · ${lam.quantity} × ${formatPeso(lam.unitPrice)} = ${formatPeso(lam.subtotal)}`] as [string, string]] : []),
        ];
      }
      case "finishing":
        return [["Paper size", d.sizeName ?? "—"], ["Quantity", String(i.quantity)]];
      case "photo": {
        const lam = laminationLine(i);
        return [
          // Photo Printing: the photo size to print (saved with the order) and its price per print
          ...(d.photoSizeName
            ? ([
                ["Photo size", d.photoSizeName.replace(" (", " — ").replace(/\)$/, "")],
                ["Price each", d.photoRate !== undefined ? formatPeso(d.photoRate) : "To be confirmed"],
              ] as [string, string][])
            : []),
          ...(d.idPhoto ? ([["Name tag", d.nameTag !== undefined ? d.nameTag : "Without"]] as [string, string][]) : []),
          ["Background", d.background ? BACKGROUND_LABELS[d.background] : "—"],
          ["Quantity", String(i.quantity)],
          ...(lam ? [["Lamination", `${lam.size} · ${lam.quantity} × ${formatPeso(lam.unitPrice)} = ${formatPeso(lam.subtotal)}`] as [string, string]] : []),
        ];
      }
      case "design":
        return [["Request", d.mode === "file" ? "Use customer's file" : "Design it for them"], ["Size", d.sizeText || "—"], ["Quantity", String(i.quantity)]];
      case "large_format":
        return [
          ["Size", sizeText(d) ?? "—"],
          ["Area", area !== null ? `${area} sq ft each${i.quantity > 1 ? ` · ${Math.round(area * i.quantity * 100) / 100} sq ft total` : ""}` : "—"],
          ["Quantity", String(i.quantity)],
          // Price per sq ft at order time = line total ÷ (area × quantity)
          ...(area && i.lineTotal !== null ? ([["Price per sq ft", formatPeso(Math.round((i.lineTotal / (area * i.quantity)) * 100) / 100)]] as [string, string][]) : []),
        ];
      case "custom":
        return [["Size", d.sizeText || "—"], ["Quantity", String(i.quantity)]];
      case "school_business":
        return [["Paper size", d.sizeName ?? "—"], ["Print", d.color ? "Color" : "B&W"], ["Quantity", String(i.quantity)]];
    }
  })();

  return (
    <article className={cn("gap-5 rounded-xl bg-surface p-4 shadow-card", i.fileName ? "grid grid-cols-[150px_minmax(0,1fr)]" : "flex flex-col")}>
      {i.fileName && <FilePreview orderRef={orderRef} position={position} fileName={i.fileName} />}
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-[0.04em] text-slate">
              {i.categoryName} · {i.serviceName}
            </p>
            <h2 className="truncate font-sans text-[15px] font-semibold">{i.fileName ?? i.serviceName}</h2>
            <p className="text-[13px] text-slate">
              {i.fileName
                ? [fileTypeLabel(i.fileName), i.kind === "document" && `${i.pages} ${i.pages === 1 ? "page" : "pages"}`, i.fileSize].filter(Boolean).join(" · ")
                : "No file attached"}
            </p>
          </div>
          {i.fileName && <DownloadButton orderRef={orderRef} position={position} fileName={i.fileName} />}
        </div>
        {/* ID photo: a print-ready sheet at the real size, with the name tag and the customer's framing */}
        {d.idPhoto && i.fileName && (
          <Link href={`/staff/print/id/${orderRef}/${position}`} target="_blank" className={buttonClasses("secondary", "md", "self-start")}>
            <Printer size={16} aria-hidden />
            Open print sheet ({i.quantity} × {d.idPhoto === "1x1" ? "1×1" : "2×2"})
          </Link>
        )}
        <dl className="grid grid-cols-3 gap-x-4 gap-y-3 text-sm">
          {fields.map(([k, v]) => (
            <div key={k} className="flex flex-col gap-0.5">
              <dt className="text-xs text-slate">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {d.notes && (
          <p className="whitespace-pre-line rounded-lg bg-bg px-3 py-2 text-sm">
            <span className="text-xs text-slate">Customer notes: </span>
            {d.notes}
          </p>
        )}
        <div className="mt-auto flex justify-between border-t border-border pt-3 text-sm">
          <span className="text-slate">
            {i.kind === "document" && i.rate !== null
              ? `${i.pages} pp × ${i.copies} × ${formatPeso(i.rate)}${itemAddOns(i) > 0 ? ` + add-ons ${formatPeso(itemAddOns(i))}` : ""}`
              : `Quantity ${i.quantity}`}
          </span>
          {isQuote(i) ? (
            <span className="rounded-full bg-pending-tint px-2 py-0.5 text-xs font-semibold text-pending">Price to be confirmed</span>
          ) : (
            <span className="tabular font-semibold">{formatPeso(itemTotal(i))}</span>
          )}
        </div>
      </div>
    </article>
  );
}
