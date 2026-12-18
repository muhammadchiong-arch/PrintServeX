"use server";

// Server Actions for the tracking page: the customer sends a GCash payment (the balance, the
// downpayment after staff set the final price, or a payment again after a rejection).
// Anyone can call these with a hand-made request, so everything is checked here AND in the
// database (supabase/016_gcash_downpayment.sql customer_submit_payment). Staff confirm every payment.

import { randomUUID } from "node:crypto";
import { matchesExtension } from "@/lib/file-signature";
import { checkGcashRef, checkReceipt, GCASH_OFF, gcashReady, normalizeGcashRef } from "@/lib/payments";
import { getPaymentSettings } from "@/lib/shop-data";
import { firstBytes, RECEIPT_PREFIX, safeName } from "@/lib/storage-check";
import { ORDER_FILES_BUCKET, supabaseAdmin } from "@/lib/supabase-admin";
import { checkTrackAccess } from "@/lib/track";

type Fail = { ok: false; error: string };
const TRY_AGAIN = "We couldn't send your payment. Please try again, or call the shop.";
// One random folder per payment screenshot: "pay-<uuid>/receipt-<name>.png"
const PAY_FOLDER = /^pay-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Step 1: a one-time link to upload the screenshot straight to Storage (private bucket)
export async function prepareTrackedReceipt(ref: string, code: string, name: string, size: number): Promise<{ ok: true; path: string; token: string } | Fail> {
  const access = await checkTrackAccess(ref, code);
  if (!access.ok) return access;
  if (typeof name !== "string" || !Number.isInteger(size)) return { ok: false, error: TRY_AGAIN };
  const problem = checkReceipt({ name, size });
  if (problem) return { ok: false, error: problem };
  const { data, error } = await supabaseAdmin.storage.from(ORDER_FILES_BUCKET).createSignedUploadUrl(`pay-${randomUUID()}/${RECEIPT_PREFIX}${safeName(name)}`);
  if (error || !data) {
    console.error("prepareTrackedReceipt:", error?.message);
    return { ok: false, error: TRY_AGAIN };
  }
  return { ok: true, path: data.path, token: data.token };
}

export type TrackedPaymentInput = { ref: string; code: string; amount: number; reference: string; receiptPath: string | null; receiptName: string | null };

// Step 2: send the payment for staff to check. The status becomes "Awaiting verification".
export async function sendTrackedPayment(input: TrackedPaymentInput): Promise<{ ok: true } | Fail> {
  if (!input || typeof input !== "object") return { ok: false, error: TRY_AGAIN };
  const access = await checkTrackAccess(input.ref, input.code);
  if (!access.ok) return access;
  const settings = await getPaymentSettings();
  if (!gcashReady(settings)) return { ok: false, error: GCASH_OFF };

  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 10_000_000) {
    return { ok: false, error: "Enter the amount you paid." };
  }
  if (typeof input.reference !== "string") return { ok: false, error: TRY_AGAIN };
  const refProblem = checkGcashRef(input.reference);
  if (refProblem) return { ok: false, error: refProblem };

  // The screenshot: in its own pay-… folder, really uploaded, really a JPG/PNG picture
  let receiptPath: string | null = null;
  if (input.receiptPath !== null) {
    const [folder, file, extra] = typeof input.receiptPath === "string" ? input.receiptPath.split("/") : [];
    if (!folder || !PAY_FOLDER.test(folder) || !file?.startsWith(RECEIPT_PREFIX) || extra !== undefined || typeof input.receiptName !== "string") {
      return { ok: false, error: TRY_AGAIN };
    }
    const { data: stored } = await supabaseAdmin.storage.from(ORDER_FILES_BUCKET).list(folder, { limit: 5 });
    const bytes = stored?.find((o) => o.name === file)?.metadata?.size ?? 0;
    if (!bytes) return { ok: false, error: "Your screenshot didn't finish uploading. Please try again." };
    const problem = checkReceipt({ name: input.receiptName, size: bytes });
    if (problem) return { ok: false, error: problem };
    const first = await firstBytes(input.receiptPath);
    if (!first) return { ok: false, error: TRY_AGAIN };
    if (!matchesExtension(input.receiptName, first)) return { ok: false, error: `${input.receiptName} isn't a real picture. Upload the screenshot of your GCash receipt.` };
    receiptPath = input.receiptPath;
  } else if (settings.receiptRequired) {
    return { ok: false, error: "Upload a screenshot of your GCash receipt." };
  }

  const { error } = await supabaseAdmin.rpc("customer_submit_payment", {
    p_ref: access.ref,
    p_amount: Math.round(input.amount * 100) / 100,
    p_reference: normalizeGcashRef(input.reference),
    p_receipt_path: receiptPath,
  });
  if (error) {
    console.error("sendTrackedPayment:", error.message);
    // The database's own rules (amount, balance, reference used…) are written for people
    return { ok: false, error: error.code === "P0001" ? error.message : TRY_AGAIN };
  }
  return { ok: true };
}
