"use client";

import { FileText, ImageIcon } from "lucide-react";
import { isImage } from "@/lib/files";
import { useObjectUrl } from "@/lib/use-object-url";

// The small picture at the left of an order card: the customer's own photo or design,
// or a document icon for PDF / DOCX (they are checked by staff after upload).
export function FileThumb({ file }: { file: File }) {
  const image = isImage(file.name);
  const url = useObjectUrl(file, image);
  return (
    <span className="flex h-12 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-[repeating-linear-gradient(135deg,#f1f4f8_0_6px,#e6ebf2_6px_12px)] text-slate lg:h-[60px] lg:w-12">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local preview of the customer's file
        <img src={url} alt={`Preview of ${file.name}`} className="size-full object-contain bg-white" />
      ) : image ? (
        <ImageIcon size={18} aria-hidden />
      ) : (
        <FileText size={18} aria-hidden />
      )}
    </span>
  );
}
