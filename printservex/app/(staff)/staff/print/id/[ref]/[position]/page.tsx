import type { Metadata } from "next";
import { IdPhotoPreview } from "@/components/order/IdPhotoPreview";
import { PrintButton } from "@/components/staff/PrintButton";
import { ORDER_FILES_BUCKET } from "@/lib/supabase-admin";
import { REF_PATTERN } from "@/lib/orders";
import { isIdPhotoSize, type LineDetails } from "@/lib/services";
import { requireStaff } from "@/lib/staff-session";
import { createStaffClient } from "@/lib/supabase-server";

export const metadata: Metadata = { title: "ID photo print sheet · PrintServeX Staff", robots: { index: false } };

type Props = { params: Promise<{ ref: string; position: string }> };

function Problem({ text }: { text: string }) {
  return <main className="p-8 text-sm text-cancelled">{text}</main>;
}

// Print-ready sheet for one 1×1 / 2×2 ID photo line: every copy at its real size (CSS inches),
// with the customer's framing and name tag. Staff print it at 100% scale ("Actual size").
export default async function IdPrintSheetPage({ params }: Props) {
  await requireStaff();
  const { ref, position } = await params;
  const pos = Number(position);
  if (!REF_PATTERN.test(ref) || !Number.isInteger(pos) || pos < 1) return <Problem text="This link isn't valid." />;

  const supabase = await createStaffClient();
  const { data: item } = await supabase
    .from("order_items")
    .select("service_name, quantity, details, file_name, storage_path, orders!inner(ref, customer_name)")
    .eq("orders.ref", ref)
    .eq("position", pos)
    .maybeSingle();
  const details = (item?.details ?? {}) as LineDetails;
  if (!item || !isIdPhotoSize(details.idPhoto)) return <Problem text="This order line isn't a 1×1 or 2×2 ID photo." />;
  if (!item.storage_path) return <Problem text="The photo was deleted. Files are kept for 30 days." />;

  const { data: link } = await supabase.storage.from(ORDER_FILES_BUCKET).createSignedUrl(item.storage_path, 600);
  if (!link) return <Problem text="The photo couldn't be opened. Refresh the page." />;

  const copies = Math.min(item.quantity, 200);
  const customer = (item.orders as unknown as { customer_name: string }).customer_name;

  return (
    <main className="flex flex-col gap-4 p-6 print:p-0">
      <style>{"@page { margin: 0.4in; } @media print { body { background: white; } }"}</style>
      <header className="flex flex-wrap items-center gap-4 print:hidden">
        <div className="flex-1">
          <h1 className="text-xl">
            {ref} · {item.service_name} × {item.quantity}
          </h1>
          <p className="text-sm text-slate">
            {customer} · {details.nameTag !== undefined ? `Name tag: ${details.nameTag}` : "Without name tag"} · In the print window, set scale to 100% (Actual size).
          </p>
        </div>
        <PrintButton label="Print sheet" />
      </header>
      {/* Every copy at the real size, 0.1 in apart so they are easy to cut */}
      <div className="flex flex-wrap gap-[0.1in] bg-white">
        {Array.from({ length: copies }, (_, i) => (
          <IdPhotoPreview key={i} src={link.signedUrl} size={details.idPhoto!} nameTag={details.nameTag} crop={details.crop} width="in" />
        ))}
      </div>
    </main>
  );
}
