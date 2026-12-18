// SERVER ONLY. Reads the first bytes of an uploaded file in the private order-files bucket,
// to check its real type (lib/file-signature.ts). Used by the order form and by tracking-page payments.
import "server-only";
import { ORDER_FILES_BUCKET, supabaseAdmin } from "@/lib/supabase-admin";

// The first 1024 bytes of an uploaded file, or null if it can't be read.
// Only those bytes are downloaded, with a short-lived link made by the server.
export async function firstBytes(path: string): Promise<Uint8Array | null> {
  const { data, error } = await supabaseAdmin.storage.from(ORDER_FILES_BUCKET).createSignedUrl(path, 60);
  if (error || !data) {
    console.error("firstBytes: signed link for type check failed", error?.message);
    return null;
  }
  try {
    const res = await fetch(data.signedUrl, { headers: { Range: "bytes=0-1023" }, cache: "no-store" });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer()).slice(0, 1024);
  } catch (e) {
    console.error("firstBytes: reading the file start failed", e);
    return null;
  }
}

// "Thesis Ch.1 (final).pdf" → "Thesis-Ch.1-final-.pdf" (Storage only accepts simple names)
export const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-100);
// The GCash receipt's file name in an upload folder ("<folder>/receipt-gcash.png")
export const RECEIPT_PREFIX = "receipt-";
