"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/Button";

// Opens the browser's print window (choose the printer, or "Save as PDF")
export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <Button size="md" onClick={() => window.print()}>
      <Printer size={16} aria-hidden />
      {label}
    </Button>
  );
}
