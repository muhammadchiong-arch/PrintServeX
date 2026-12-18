"use server";

// Server Actions for the customer order form (C2 → C3). These run ONLY on the server.
// Anyone can call them with a hand-made request, so every input is checked again here.

import { randomUUID } from "node:crypto";
import { matchesExtension } from "@/lib/file-signature";
import { checkFileMeta, formatFileSize } from "@/lib/files";
import { formatPeso } from "@/lib/format";
import { normalizePhone, validateDetails } from "@/lib/order-details";
import {
  parseFileMetas,
  parsePlaceOrderInput,
  type PlaceOrderResult,
  type PrepareUploadsResult,
} from "@/lib/order-input";
import type { Order, OrderItem } from "@/lib/orders";
import { checkGcashRef, checkReceipt, GCASH_OFF, gcashReady, payAmountProblem, requiredDownpayment } from "@/lib/payments";
import { photoSizeText, priceLine } from "@/lib/price";
import { getPricingData, toPrices } from "@/lib/pricing-data";
import { checkLineDetails } from "@/lib/services";
import { getPaymentSettings } from "@/lib/shop-data";
import { getCurrentStaff } from "@/lib/staff-session";
import { firstBytes, RECEIPT_PREFIX, safeName } from "@/lib/storage-check";
import { UPLOAD_RULES } from "@/lib/shop";
import { ORDER_FILES_BUCKET, supabaseAdmin } from "@/lib/supabase-admin";

const TRY_AGAIN = "We couldn't save your order. Please try again, or call the shop.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;


/**
 * Step 1 of submitting: checks the files and gives the browser one-time upload links.
 * The files then go straight from the browser to Supabase Storage. They don't pass through
 * our server, because Vercel's free plan only accepts about 4.5 MB per request.
 */
// rawReceipt: the GCash receipt (Step 4), in the same private folder as the order's files
export async function prepareUploads(raw: unknown, rawReceipt: unknown = null): Promise<PrepareUploadsResult> {
  const files = parseFileMetas(raw);
  const receipt = rawReceipt === null ? null : (parseFileMetas([rawReceipt])?.[0] ?? null);
  if (rawReceipt !== null && !receipt) return { ok: false, error: TRY_AGAIN };
  if (!files || (files.length === 0 && !receipt)) return { ok: false, error: "Add at least one file." };
  if (files.length > UPLOAD_RULES.maxFilesPerOrder) {
    return { ok: false, error: `You can send up to ${UPLOAD_RULES.maxFilesPerOrder} files per order.` };
  }
  for (const f of files) {
    const problem = checkFileMeta(f.name, f.size);
    if (problem) return { ok: false, error: problem };
  }
  const receiptProblem = receipt && checkReceipt(receipt);
  if (receiptProblem) return { ok: false, error: receiptProblem };

  // Each order gets its own random folder, so nobody can guess another customer's files
  const batch = randomUUID();
  const ticket = async (path: string) => {
    const { data, error } = await supabaseAdmin.storage.from(ORDER_FILES_BUCKET).createSignedUploadUrl(path);
    if (error) throw error;
    return { path: data.path, token: data.token };
  };
  try {
    const uploads = await Promise.all(files.map((f, i) => ticket(`${batch}/${i + 1}-${safeName(f.name)}`)));
    return { ok: true, batch, uploads, receipt: receipt ? await ticket(`${batch}/${RECEIPT_PREFIX}${safeName(receipt.name)}`) : null };
  } catch (e) {
    console.error("prepareUploads failed", e);
    return { ok: false, error: TRY_AGAIN };
  }
}

/**
 * Step 2 of submitting: saves the order after the files are uploaded.
 * Business rules checked here, on the server:
 * - customer details are valid and the privacy box was checked
 * - every service exists and is still offered; its file rule and file types are followed
 * - every file really is in Storage, inside this order's folder, and follows the size rule
 * - the price is calculated HERE from the database prices (the browser sends no price);
 *   services without a price are saved as "to be confirmed" (line_total null)
 * - the reference number comes from the database (numbered per day)
 */
export async function placeOrder(raw: unknown): Promise<PlaceOrderResult> {
  const input = parsePlaceOrderInput(raw);
  const withFiles = input?.items.filter((i) => i.path !== null) ?? [];
  const receiptPath = input?.payment?.receiptPath ?? null;
  const usesFolder = withFiles.length > 0 || receiptPath !== null;
  if (!input || (usesFolder && !UUID.test(input.batch))) return { ok: false, error: TRY_AGAIN };

  // Walk-in orders: only signed-in staff, and the customer agrees to privacy at the counter
  const staff = input.walkIn ? await getCurrentStaff() : null;
  if (input.walkIn && !staff) return { ok: false, error: "You were signed out. Sign in again, then retry." };

  const detailErrors = Object.values(validateDetails(input.customer, { requireConsent: !input.walkIn }));
  if (detailErrors.length > 0) return { ok: false, error: detailErrors[0] ?? TRY_AGAIN };
  if (input.items.length === 0 || input.items.length > UPLOAD_RULES.maxFilesPerOrder) return { ok: false, error: TRY_AGAIN };

  // Are the files really uploaded? Read their real sizes from Storage (not from the browser).
  const storedSizes = new Map<string, number>();
  if (usesFolder) {
    const { data: stored, error: listError } = await supabaseAdmin.storage.from(ORDER_FILES_BUCKET).list(input.batch, { limit: 100 });
    if (listError) {
      console.error("placeOrder: listing files failed", listError);
      return { ok: false, error: TRY_AGAIN };
    }
    for (const o of stored) storedSizes.set(`${input.batch}/${o.name}`, o.metadata?.size ?? 0);
  }

  // Services and prices straight from the database (active ones only)
  const pricing = await getPricingData();
  if (!pricing) return { ok: false, error: TRY_AGAIN };
  const prices = toPrices(pricing);
  const sizeIds = pricing.sizes.map((s) => s.id);

  const rows = [];
  const items: OrderItem[] = [];
  let total = 0;
  for (const [index, item] of input.items.entries()) {
    const service = pricing.services.find((s) => s.id === item.serviceId);
    const category = service && pricing.categories.find((c) => c.key === service.categoryKey);
    if (!service || !category) return { ok: false, error: "A service in your order is no longer offered. Please go back and choose again." };

    // The file: really uploaded to this order's folder, and a type this service accepts
    let bytes: number | null = null;
    if (item.path !== null && item.fileName !== null) {
      bytes = storedSizes.get(item.path) ?? 0;
      if (!bytes || !item.path.startsWith(`${input.batch}/`)) {
        return { ok: false, error: `${item.fileName} didn't finish uploading. Please try again.` };
      }
      const fileProblem = checkFileMeta(item.fileName, bytes, service);
      if (fileProblem) return { ok: false, error: fileProblem };
      // The name says JPG / PNG / PDF / DOCX: check the file's first bytes really are that type
      const first = await firstBytes(item.path);
      if (!first) return { ok: false, error: TRY_AGAIN };
      if (!matchesExtension(item.fileName, first)) {
        return { ok: false, error: `${item.fileName} isn't a real ${item.fileName.split(".").pop()?.toUpperCase()} file. Please upload the original file.` };
      }
    }

    // Document Printing needs its print options; the other services don't take them
    if ((service.kind === "document") !== (item.options !== null)) return { ok: false, error: TRY_AGAIN };
    const options = item.options ?? { sizeId: "", typeId: "", color: false, pages: 1, copies: 1, binding: false, lamination: false, laminationSize: null };
    const details = { ...item.details };
    const line = { service, options, details, hasFile: bytes !== null };
    const problem = checkLineDetails(service, details, line.hasFile, sizeIds);
    if (problem) return { ok: false, error: `${service.name}: ${problem}` };
    const price = priceLine(prices, line, sizeIds);
    if (!price) {
      return { ok: false, error: `The options for ${item.fileName ?? service.name} are no longer offered. Please choose others.` };
    }
    const lineTotal = price.status === "priced" ? price.total : null;
    // Same as priceOrder: a "price confirmed by staff" line still adds its lamination to the estimate
    total += lineTotal ?? price.lamination?.amount ?? 0;

    // Copy names in, so later renames or archived options never change this order
    const sizeName = pricing.sizes.find((s) => s.id === (service.kind === "document" ? options.sizeId : details.sizeId))?.name;
    if (details.sizeId) details.sizeName = sizeName;
    const doc = service.kind === "document" && price.status === "priced" ? price.file : null;
    // Keep the lamination size and its price each with the order (lamination_price = the subtotal).
    // Only the server's own price is saved, never a value from the browser.
    delete details.laminationRate;
    if (price.lamination) {
      details.laminationSize = price.lamination.size;
      details.laminationRate = price.lamination.rate;
    } else {
      delete details.laminationSize;
    }
    const paperName = doc ? pricing.types.find((t) => t.id === options.typeId)?.name : undefined;
    if (doc && (!sizeName || !paperName)) return { ok: false, error: TRY_AGAIN };
    // Document: keep the paper size and type ids, so starting the print can check and take that
    // paper from inventory (supabase/011_inventory_links.sql). Names can change; ids don't.
    delete details.typeId;
    if (doc) {
      details.sizeId = options.sizeId;
      details.typeId = options.typeId;
    }
    // Photo Printing: keep the photo size name and its price per print with the order
    delete details.photoSizeName;
    delete details.photoRate;
    if (service.defaults.printSizes) {
      const size = prices.photoSizes.find((p) => p.key === details.photoSize);
      if (!size) return { ok: false, error: TRY_AGAIN }; // priceLine already refused this
      details.photoSizeName = photoSizeText(size);
      if (size.price !== null) details.photoRate = size.price;
    } else {
      delete details.photoSize;
    }
    // ID photo: keep the size with the order line, for the staff print sheet
    delete details.idPhoto;
    if (service.defaults.idPhoto) details.idPhoto = service.defaults.idPhoto;
    const quantity = service.kind === "document" ? options.copies : (details.quantity ?? 1);

    rows.push({
      position: index + 1,
      service_id: service.id,
      service_name: service.name,
      category_name: category.name,
      kind: service.kind,
      quantity,
      details,
      file_name: item.fileName,
      file_size_bytes: bytes,
      storage_path: item.path,
      size_name: doc ? sizeName : null,
      paper_name: doc ? paperName : null,
      color: doc ? options.color : null,
      pages: doc ? options.pages : null,
      copies: doc ? options.copies : null,
      binding: doc ? options.binding : false,
      lamination: price.lamination !== null,
      rate: doc ? doc.rate : null,
      binding_price: doc ? doc.binding : 0,
      lamination_price: price.lamination?.amount ?? 0,
      line_total: lineTotal,
    });
    items.push({
      serviceName: service.name,
      categoryName: category.name,
      kind: service.kind,
      quantity,
      details,
      fileName: item.fileName,
      fileSize: bytes === null ? null : formatFileSize(bytes),
      size: doc ? (sizeName ?? null) : null,
      paper: doc ? (paperName ?? null) : null,
      color: doc ? options.color : null,
      pages: doc ? options.pages : null,
      copies: doc ? options.copies : null,
      binding: doc ? options.binding : false,
      lamination: price.lamination !== null,
      rate: doc ? doc.rate : null,
      addOnsTotal: (doc ? doc.binding : 0) + (price.lamination?.amount ?? 0),
      lineTotal,
    });
  }

  total = Math.round(total * 100) / 100;
  const customer = {
    name: input.customer.name.trim(),
    phone: normalizePhone(input.customer.phone),
    email: input.customer.email.trim() || undefined,
  };

  // ---------- Payment (Step 4) ----------
  // Online: only the method, the reference, the receipt and "pay in full" come from the browser; the amount
  // is worked out HERE from the server's total and the shop's downpayment rule. Walk-in: staff also send the
  // amount received. The database checks every rule again (supabase/016, 017) and sets the status.
  // Business rule: online customers pay by GCash only. Walk-ins pay cash or GCash, full or a downpayment.
  const settings = await getPaymentSettings();
  if (!input.payment) return { ok: false, error: "Go back to Payment and check how you'll pay." };
  const method = input.payment.method;
  const quotes = rows.filter((r) => r.line_total === null).length;
  let reference: string | null = null;
  let amount: number | null = null;
  if (!staff) {
    if (method !== "gcash") return { ok: false, error: "Online orders are paid by GCash. Go back to Payment." };
    if (!gcashReady(settings)) return { ok: false, error: GCASH_OFF };
  }
  if (quotes === 0 && total > 0) {
    // Full payment, or a downpayment / partial payment of at least the required downpayment.
    // Online: nothing typed = the required downpayment. Walk-in: staff type what they received.
    amount = input.payment.payFull ? total : (input.payment.amount ?? (staff ? null : requiredDownpayment(total, settings.downpayment)));
    const problem = amount === null ? "Enter the amount received." : payAmountProblem(amount, settings, total);
    if (problem) return { ok: false, error: problem };
  }
  const paysNow = amount !== null;
  const needsGcashDetails = paysNow && method === "gcash";
  if (paysNow && method === "cash" && (input.payment.reference || receiptPath !== null)) {
    return { ok: false, error: "A GCash reference is only for GCash payments." };
  }
  // The money was taken for the total shown. If prices changed meanwhile, nothing is saved.
  if (paysNow && (input.expectedTotal === null || Math.abs(input.expectedTotal - total) > 0.004)) {
    return { ok: false, error: `Prices changed while you were ordering. The total is now ${formatPeso(total)}. Go back to Payment to check it before you pay.` };
  }
  if (needsGcashDetails || (paysNow && !staff)) {
    reference = input.payment.reference ?? "";
    const refProblem = checkGcashRef(reference);
    if (refProblem) return { ok: false, error: refProblem };
    if (receiptPath !== null) {
      const name = input.payment.receiptName ?? "";
      const bytes = storedSizes.get(receiptPath) ?? 0;
      if (!bytes || !receiptPath.startsWith(`${input.batch}/${RECEIPT_PREFIX}`)) {
        return { ok: false, error: "Your receipt didn't finish uploading. Please try again." };
      }
      const problem = checkReceipt({ name, size: bytes });
      if (problem) return { ok: false, error: problem };
      const first = await firstBytes(receiptPath);
      if (!first) return { ok: false, error: TRY_AGAIN };
      if (!matchesExtension(name, first)) return { ok: false, error: `${name} isn't a real picture. Upload the screenshot of your GCash receipt.` };
    } else if (settings.receiptRequired && !staff) {
      return { ok: false, error: "Upload a screenshot of your GCash receipt." };
    }
  } else if (input.payment.reference || receiptPath !== null) {
    return { ok: false, error: "Some prices are confirmed by staff first. You pay on the tracking page after that." };
  }

  const { data: ref, error } = await supabaseAdmin.rpc("create_order", {
    p_source: staff ? "walk-in" : "online",
    p_customer_name: customer.name,
    p_customer_phone: customer.phone,
    p_customer_email: customer.email ?? "",
    p_estimated_total: total,
    p_items: rows,
    p_created_by: staff?.id ?? null,
    p_actor_label: staff?.name ?? "Online order",
    p_checkout_id: input.checkoutId,
    p_payment_method: method,
    p_gcash_reference: needsGcashDetails ? reference : null,
    p_receipt_path: needsGcashDetails ? receiptPath : null,
    p_payment_amount: amount,
  });
  if (error || typeof ref !== "string") {
    console.error("placeOrder: create_order failed", error);
    // The database's own rules (e.g. a GCash reference already used) are written for people
    return { ok: false, error: error?.code === "P0001" ? error.message : TRY_AGAIN };
  }

  if (staff) {
    await supabaseAdmin.from("audit_log").insert({ actor_id: staff.id, actor_label: staff.name, action: "Walk-in order created", details: `${ref} · ${customer.name}` });
  }

  const now = new Date().toISOString();
  const order: Order = {
    ref,
    source: staff ? "walk-in" : "online",
    customer,
    items,
    status: "pending",
    createdAt: now,
    history: [staff ? { status: "pending", at: now, by: staff.name, note: "Walk-in" } : { status: "pending", at: now, by: "Online order" }],
    paymentInfo: {
      method,
      // Walk-in money is received now; an online GCash payment waits for an admin to check it
      status: !paysNow ? "unpaid" : staff ? (amount !== null && amount >= total ? "paid" : "partial") : "pending_verification",
      amount,
      reference: reference ?? undefined,
      hasReceipt: needsGcashDetails && receiptPath !== null,
    },
  };
  return { ok: true, order };
}
