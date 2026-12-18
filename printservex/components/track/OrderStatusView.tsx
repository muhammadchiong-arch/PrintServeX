"use client";

import Link from "next/link";
import { ArrowLeft, CircleCheck, CircleX, MessageSquareText } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { formatPeso } from "@/lib/format";
import { balanceDue, describeItem, estimatedTotal, isQuote, itemTotal, paidSoFar, PAYMENT_LABELS, type Order } from "@/lib/orders";
import { downpaymentText, METHOD_LABELS, PAYMENT_STATUS_LABELS, type PaymentSettings } from "@/lib/payments";
import { canPayOnline, PayOnline } from "./PayOnline";
import { useShop } from "@/components/ShopProvider";
import { StatusTimeline } from "./StatusTimeline";

const sectionTitle = "text-xs font-semibold uppercase tracking-[0.06em] text-slate";

// C5: what the customer sees after a successful lookup
// settings + code: to pay by GCash on this page (the code is the last 4 digits the customer typed)
export function OrderStatusView({ order, settings, code }: { order: Order; settings: PaymentSettings; code: string }) {
  const shop = useShop();
  const estimate = estimatedTotal(order);
  const finalChanged = order.final && order.final.amount !== estimate;
  // Downpayments and other partial payments (supabase/015), until the order is completed
  const paid = paidSoFar(order);
  const showBalance = !order.payment && !!order.payments && paid > 0 && order.status !== "cancelled";

  return (
    <div className="flex flex-col gap-3">
      <div className="-ml-2 flex items-center gap-1">
        <Link href="/track" aria-label="Look up another order" className="flex size-11 items-center justify-center rounded-lg hover:bg-surface">
          <ArrowLeft size={24} aria-hidden />
        </Link>
        <h1 className="tabular font-heading text-base font-semibold sm:text-xl">{order.ref}</h1>
      </div>

      <Card padding="sm" className="flex flex-col gap-4 sm:p-6">
        <StatusBadge status={order.status} className="self-start py-1 pl-2.5 pr-3 text-sm" />
        <StatusTimeline order={order} />
      </Card>

      {order.status === "ready" && (
        <p className="flex gap-2 rounded-lg bg-ready-tint p-3 text-sm text-[#5b21b6]">
          <MessageSquareText size={20} aria-hidden className="shrink-0" />
          <span>
            <b>Pickup note:</b> {shop.pickupNote}
          </span>
        </p>
      )}
      {order.status === "cancelled" && order.cancelReason && (
        <p className="flex gap-2 rounded-lg bg-cancelled-tint p-3 text-sm text-cancelled">
          <CircleX size={20} aria-hidden className="shrink-0" />
          <span>
            <b>Reason:</b> {order.cancelReason} Questions? Call {shop.phone}.
          </span>
        </p>
      )}

      {/* Design check for tarpaulins and other large-format files (supabase/015) */}
      {order.design?.status === "revision" && order.status === "pending" && (
        <p className="flex gap-2 rounded-lg bg-pending-tint p-3 text-sm text-pending">
          <MessageSquareText size={20} aria-hidden className="shrink-0" />
          <span>
            <b>Your design needs a change:</b> {order.design.note} Please call {shop.phone} or visit the shop with the updated file. We start printing once it&apos;s approved.
          </span>
        </p>
      )}
      {order.design?.status === "pending" && order.status === "pending" && (
        <p className="rounded-lg bg-surface p-3 text-sm text-slate">Staff are checking your design file before printing.</p>
      )}

      <Card padding="sm" className="flex flex-col gap-2 text-sm sm:p-6">
        <h2 className={sectionTitle}>Order details</h2>
        {order.items.map((i, index) => (
          <div key={`${index}-${i.fileName ?? i.serviceName}`} className="flex justify-between gap-3">
            <span className="min-w-0">
              <span className="font-medium">{i.serviceName ?? "Document printing"}</span>
              {i.fileName && <span className="break-all text-slate"> · {i.fileName}</span>}
              <span className="block text-xs text-slate">{describeItem(i)}</span>
            </span>
            {isQuote(i) ? (
              <span className="shrink-0 text-xs text-slate">To be confirmed</span>
            ) : (
              <span className="tabular shrink-0">{formatPeso(itemTotal(i))}</span>
            )}
          </div>
        ))}

        <div className="flex justify-between border-t border-border pt-2 text-slate">
          <span>Estimated price</span>
          <span className={finalChanged ? "tabular line-through" : "tabular"}>{formatPeso(estimate)}</span>
        </div>
        {order.final ? (
          <>
            <div className="flex justify-between text-base font-semibold">
              <span>Final price</span>
              <span className="tabular">{formatPeso(order.final.amount)}</span>
            </div>
            {order.final.note && <p className="text-xs text-slate">Adjusted by staff: {order.final.note}</p>}
          </>
        ) : (
          order.status !== "cancelled" && (
            <p className="text-xs text-slate">
              {order.items.some(isQuote) ? "Some items are priced by staff, so the estimate isn't complete. " : ""}
              Staff confirm the final price after checking your order.
            </p>
          )
        )}

        {/* The payment chosen at checkout, until the order is completed */}
        {!order.payment && order.paymentInfo && order.status !== "cancelled" && (
          <div className="flex flex-col gap-1 border-t border-border pt-2">
            <div className="flex justify-between gap-3">
              <span className="text-slate">Payment</span>
              <span className="text-right font-medium">
                {METHOD_LABELS[order.paymentInfo.method]} · {PAYMENT_STATUS_LABELS[order.paymentInfo.status]}
              </span>
            </div>
            {order.paymentInfo.reference && <p className="text-xs text-slate">GCash reference {order.paymentInfo.reference}</p>}
            {order.paymentInfo.status === "pending_verification" && (
              <p className="text-xs text-slate">
                Staff are checking your GCash payment of {formatPeso(order.paymentInfo.amount ?? 0)}. It counts once they confirm it.
              </p>
            )}
            {order.paymentInfo.rejectReason && order.paymentInfo.status !== "pending_verification" && (
              <p className="rounded-lg bg-cancelled-tint p-2 text-xs text-cancelled">
                We couldn&apos;t confirm your last GCash payment ({order.paymentInfo.rejectReason}). Please send it again below, or call {shop.phone}.
              </p>
            )}
            {order.downpayment && order.items.some(isQuote) && !order.final && order.status === "pending" && (
              <p className="text-xs text-slate">
                Staff will set the final price after checking your order. Then pay the downpayment ({downpaymentText(order.downpayment)}) here by GCash.
              </p>
            )}
          </div>
        )}

        {showBalance && (
          <div className="flex flex-col gap-1 border-t border-border pt-2">
            <div className="flex justify-between">
              <span className="text-slate">Paid so far</span>
              <span className="tabular">{formatPeso(paid)}</span>
            </div>
            <div className="flex justify-between font-semibold">
              <span>Balance</span>
              <span className="tabular">{formatPeso(balanceDue(order))}</span>
            </div>
            {balanceDue(order) > 0 && (
              <p className="text-xs text-slate">{order.source === "online" ? "Pay the balance by GCash below." : "Pay the balance at the counter (cash or GCash)."}</p>
            )}
          </div>
        )}

        {order.payment && (
          <div className="flex justify-between border-t border-border pt-2">
            <span className="flex items-center gap-1.5 font-semibold text-completed">
              <CircleCheck size={20} aria-hidden />
              Paid · {PAYMENT_LABELS[order.payment.method]}
            </span>
            <span className="tabular">{formatPeso(order.payment.amount)}</span>
          </div>
        )}
      </Card>

      {canPayOnline(order, settings) && <PayOnline order={order} settings={settings} code={code} />}
    </div>
  );
}
