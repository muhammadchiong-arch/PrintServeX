import type { Metadata } from "next";
import { PrintButton } from "@/components/staff/PrintButton";
import { formatDateTime, formatPeso, formatPhone } from "@/lib/format";
import { rowToOrder, selectOrders, type OrderRow } from "@/lib/order-rows";
import { amountDue, balanceDue, paymentStatusOf, describeItem, isQuote, itemTotal, PAYMENT_LABELS, paidSoFar, REF_PATTERN, type Order } from "@/lib/orders";
import type { Shop } from "@/lib/shop";
import { PAYMENT_STATUS_LABELS, receiptNo } from "@/lib/payments";
import { getShop } from "@/lib/shop-data";
import { requireStaff } from "@/lib/staff-session";
import { createStaffClient } from "@/lib/supabase-server";

export const metadata: Metadata = { title: "Receipt · PrintServeX Staff", robots: { index: false } };

type Props = { params: Promise<{ ref: string }>; searchParams: Promise<{ payment?: string | string[] }> };

function Problem({ text }: { text: string }) {
  return <main className="p-8 text-sm text-cancelled">{text}</main>;
}

// Staff only (see proxy.ts), opened from the Payments card on an order:
// - ?payment=<id>: the receipt of ONE payment (receipt number, amount, previous and remaining balance)
// - no ?payment: the statement of the whole order (lines, total, every payment, balance)
// Only confirmed payments are in order_payments, so a GCash payment waiting for a check never gets a receipt.
export default async function ReceiptPage({ params, searchParams }: Props) {
  await requireStaff();
  const { ref } = await params;
  const { payment: paymentParam } = await searchParams;
  if (!REF_PATTERN.test(ref)) return <Problem text="This link isn't valid." />;

  const supabase = await createStaffClient();
  const [{ data, error }, shop] = await Promise.all([selectOrders((columns) => supabase.from("orders").select(columns).eq("ref", ref).maybeSingle()), getShop()]);
  if (error) return <Problem text="The order couldn't be loaded. Refresh the page." />;
  if (!data) return <Problem text="No order with this reference number." />;
  const order = rowToOrder(data as unknown as OrderRow);
  const payments = order.payments ?? [];
  const total = amountDue(order);
  const paid = paidSoFar(order);
  const balance = balanceDue(order);
  const status = paymentStatusOf(order);
  if (typeof paymentParam === "string") {
    const index = payments.findIndex((p) => String(p.id) === paymentParam);
    if (index === -1) return <Problem text="This payment isn't in the order's payment history." />;
    return <PaymentReceipt order={order} index={index} shop={shop} />;
  }

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-5 bg-white p-6 text-sm print:max-w-none print:p-0">
      <style>{"@page { margin: 0.5in; } @media print { body { background: white; } }"}</style>
      <div className="flex justify-end print:hidden">
        <PrintButton label="Print receipt" />
      </div>
      <header className="flex flex-col gap-0.5 text-center">
        <h1 className="text-xl">{shop.name}</h1>
        <p className="text-slate">
          {shop.address}, {shop.area} · {shop.phone}
        </p>
      </header>
      <section className="flex flex-col gap-0.5 border-y border-border py-3">
        <p className="font-semibold">Statement of account · order {order.ref}</p>
        <p>
          {order.customer.name} · {formatPhone(order.customer.phone)}
        </p>
        <p className="text-slate">Printed {formatDateTime(new Date().toISOString())}</p>
      </section>

      <table className="w-full">
        <thead>
          <tr className="text-left text-xs text-slate">
            <th className="pb-1 font-medium">Item</th>
            <th className="pb-1 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((item, i) => (
            <tr key={i} className="align-top">
              <td className="py-1 pr-3">
                <span className="font-medium">{item.serviceName}</span>
                <br />
                <span className="text-xs text-slate">{describeItem(item)}</span>
              </td>
              <td className="tabular py-1 text-right">{isQuote(item) && order.final ? "In final price" : isQuote(item) ? "To be confirmed" : formatPeso(itemTotal(item))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="flex flex-col gap-1 border-t border-border pt-3">
        <div className="flex justify-between font-semibold">
          <span>{order.final ? "Final price" : "Total"}</span>
          <span className="tabular">{formatPeso(total)}</span>
        </div>
        {order.final?.note && <p className="text-xs text-slate">{order.final.note}</p>}
      </section>

      <section className="flex flex-col gap-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate">Payments received</p>
        {payments.length === 0 && <p className="text-slate">No payments yet.</p>}
        {payments.map((p) => (
          <div key={p.id} className="flex justify-between gap-3">
            <span>
              {receiptNo(p.id)} · {formatDateTime(p.at)} · {PAYMENT_LABELS[p.method]}
              {p.reference && ` · ref ${p.reference}`}
            </span>
            <span className="tabular">{formatPeso(p.amount)}</span>
          </div>
        ))}
        <div className="mt-1 flex justify-between border-t border-border pt-2">
          <span>Paid so far</span>
          <span className="tabular">{formatPeso(paid)}</span>
        </div>
        <div className="flex justify-between text-base font-semibold">
          <span>Balance</span>
          <span className="tabular">{formatPeso(balance)}</span>
        </div>
        <p className="text-slate">Payment status: {PAYMENT_STATUS_LABELS[status]}</p>
      </section>
      <footer className="border-t border-border pt-3 text-center text-xs text-slate">Thank you! Keep this receipt and your reference number for pickup.</footer>
    </main>
  );
}

// One payment's receipt. The balances are the ones at that moment (order_payments.balance_after, 017).
function PaymentReceipt({ order, index, shop }: { order: Order; index: number; shop: Shop }) {
  const payments = order.payments ?? [];
  const p = payments[index];
  const total = amountDue(order);
  const paidThrough = Math.round(payments.slice(0, index + 1).reduce((sum, x) => sum + x.amount, 0) * 100) / 100;
  const remaining = p.balanceAfter ?? Math.max(0, Math.round((total - paidThrough) * 100) / 100);
  const previous = Math.round((remaining + p.amount) * 100) / 100;
  const kind = index === 0 ? (remaining === 0 ? "Full payment" : "Downpayment") : remaining === 0 ? "Final payment" : "Partial payment";
  const row = (label: string, value: string, strong = false) => (
    <div className={strong ? "flex justify-between text-base font-semibold" : "flex justify-between"}>
      <span className={strong ? undefined : "text-slate"}>{label}</span>
      <span className="tabular text-right">{value}</span>
    </div>
  );

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 bg-white p-6 text-sm print:max-w-none print:p-0">
      <style>{"@page { margin: 0.5in; } @media print { body { background: white; } }"}</style>
      <div className="flex justify-end print:hidden">
        <PrintButton label="Print receipt" />
      </div>
      <header className="flex flex-col gap-0.5 text-center">
        <h1 className="text-xl">{shop.name}</h1>
        <p className="text-slate">
          {shop.address}, {shop.area} · {shop.phone}
        </p>
        <p className="mt-2 font-semibold uppercase tracking-wide">Payment receipt</p>
      </header>
      <section className="flex flex-col gap-1 border-y border-border py-3">
        {row("Receipt no.", receiptNo(p.id))}
        {row("Order no.", order.ref)}
        {row("Customer", `${order.customer.name} · ${formatPhone(order.customer.phone)}`)}
        {row("Transaction", order.source === "online" ? "Online order" : "Walk-in")}
        {row("Date", formatDateTime(p.at))}
      </section>
      <section className="flex flex-col gap-1">
        {row("Payment", kind)}
        {row("Method", PAYMENT_LABELS[p.method] + (p.reference ? ` · ref ${p.reference}` : ""))}
        {row("Previous balance", formatPeso(previous))}
        {row("Amount paid", formatPeso(p.amount), true)}
        {row("Remaining balance", formatPeso(remaining), true)}
      </section>
      <section className="flex flex-col gap-1 border-t border-border pt-3">
        {row(order.final ? "Order total (final price)" : "Order total", formatPeso(total))}
        {row("Total paid so far", formatPeso(paidThrough))}
        {row(p.source === "online" ? "Confirmed by" : "Received by", p.by)}
      </section>
      <footer className="border-t border-border pt-3 text-center text-xs text-slate">Thank you! Keep this receipt and your order number for pickup.</footer>
    </main>
  );
}

