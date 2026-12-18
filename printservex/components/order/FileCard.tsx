"use client";

import { useState } from "react";
import { CircleAlert, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { ToggleChip } from "@/components/ui/ToggleChip";
import { formatFileSize } from "@/lib/files";
import { formatPeso } from "@/lib/format";
import { isLaminationSize, laminationRange, type AddOns, type FilePrice, type PrintOptions } from "@/lib/price";
import { LIMITS, type LineDetails } from "@/lib/services";
import { Textarea } from "@/components/ui/Textarea";
import { FileThumb } from "./FileThumb";
import type { Catalog, OrderLine } from "./types";

type FileCardProps = {
  item: OrderLine & { file: File }; // a Document Printing line always has a file
  price: FilePrice | null; // null = this combination isn't offered
  addOns: AddOns; // null = not offered right now
  catalog: Catalog;
  onChange: (patch: Partial<PrintOptions>) => void;
  onDetails: (patch: Partial<LineDetails>) => void;
  onRemove: () => void;
  showProblem: boolean; // true after the customer tried to continue
};

const MAX_PAGES = 2000;


// One uploaded document with all its print options
export function FileCard({ item, price, addOns, catalog, onChange, onDetails, onRemove, showProblem }: FileCardProps) {
  const o = item.options;
  // The Pages box keeps its own text so the customer can clear it and type a new number
  const [pagesInput, setPagesInput] = useState(String(o.pages));
  const pagesValid = /^\d+$/.test(pagesInput) && Number(pagesInput) >= 1 && Number(pagesInput) <= MAX_PAGES;
  const needsLaminationSize = o.lamination && Boolean(addOns.lamination) && !o.laminationSize;
  // Lamination sizes and their prices, as set by the admin
  const lamRange = laminationRange(addOns);
  const laminationOptions = [
    { value: "", label: "Choose a size" },
    ...(addOns.lamination?.sizes ?? []).map((s) => ({ value: s.id, label: `${s.label} · ${formatPeso(s.price)}/sheet` })),
  ];
  const pagesText = item.pagesDetected ? `${item.pagesDetected} ${item.pagesDetected === 1 ? "page" : "pages"}` : "Pages not counted";

  return (
    <article aria-label={item.file.name} className="flex flex-col gap-4 rounded-xl bg-surface p-4 shadow-card lg:gap-5 lg:p-6">
      <div className="flex items-center gap-3 lg:gap-4">
        <FileThumb file={item.file} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold lg:text-base">{item.file.name}</p>
          <p className="text-xs text-slate lg:text-sm">
            {pagesText} · {formatFileSize(item.file.size)}
          </p>
        </div>
        <span className="tabular font-heading text-lg font-semibold max-lg:hidden">{price ? formatPeso(price.total) : "—"}</span>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${item.file.name}`}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-slate transition-colors duration-150 hover:bg-cancelled-tint hover:text-cancelled"
        >
          <Trash2 size={20} aria-hidden />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.3fr)_minmax(0,1.2fr)_minmax(0,0.75fr)_minmax(0,1fr)]">
        <Select
          label="Paper size"
          value={o.sizeId}
          onChange={(e) => onChange({ sizeId: e.target.value })}
          options={catalog.sizes.map((s) => ({ value: s.id, label: s.name }))}
        />
        <Select
          label="Paper type"
          value={o.typeId}
          onChange={(e) => onChange({ typeId: e.target.value })}
          options={catalog.types.map((t) => ({ value: t.id, label: t.name }))}
        />
        <div className="col-span-2 lg:col-span-1">
          <SegmentedControl
            label="Print"
            value={o.color ? "color" : "bw"}
            onChange={(v) => onChange({ color: v === "color" })}
            options={[
              { value: "bw", label: "B&W" },
              { value: "color", label: "Color" },
            ]}
          />
        </div>
        <Input
          label="Pages"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_PAGES}
          value={pagesInput}
          onChange={(e) => {
            setPagesInput(e.target.value);
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= 1 && n <= MAX_PAGES) onChange({ pages: n });
          }}
          onBlur={() => setPagesInput(String(o.pages))}
          error={pagesValid ? undefined : `Enter 1 to ${MAX_PAGES}.`}
          hint={item.pagesDetected ? undefined : "Type the page count."}
        />
        <NumberStepper label="Copies" value={o.copies} onChange={(copies) => onChange({ copies })} />
      </div>

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="w-[220px] max-w-full">
          <SegmentedControl
            label="Sides"
            value={item.details.sides ?? "single"}
            onChange={(sides) => onDetails({ sides })}
            options={[
              { value: "single", label: "Single" },
              { value: "double", label: "Double" },
            ]}
          />
        </div>
      {(addOns.binding || addOns.lamination) && (
        <div className="flex flex-wrap items-center gap-2 pb-0.5">
          <span className="mr-1 text-sm font-medium max-lg:sr-only">Add-ons</span>
          {addOns.binding && (
            <ToggleChip pressed={o.binding} onToggle={() => onChange({ binding: !o.binding })}>
              {addOns.binding.label} +{formatPeso(addOns.binding.price)}
            </ToggleChip>
          )}
          {addOns.lamination && (
            // Turning lamination off also clears its size
            <ToggleChip pressed={o.lamination} onToggle={() => onChange({ lamination: !o.lamination, laminationSize: null })}>
              {addOns.lamination.label} {lamRange && `+${formatPeso(lamRange.min)}–${formatPeso(lamRange.max)}/sheet`}
            </ToggleChip>
          )}
        </div>
      )}
      {o.lamination && addOns.lamination && (
        <div className="w-[220px] max-w-full">
          <Select
            label="Lamination size"
            value={o.laminationSize ?? ""}
            onChange={(e) => onChange({ laminationSize: isLaminationSize(e.target.value) ? e.target.value : null })}
            options={laminationOptions}
            error={showProblem && needsLaminationSize ? "Choose a lamination size." : undefined}
          />
        </div>
      )}
      </div>

      {/* Pages and copies are separate: the price is pages × copies × price per page */}
      {price && (
        <p className="-mt-2 text-xs text-slate">
          {o.pages} {o.pages === 1 ? "page" : "pages"} × {o.copies} {o.copies === 1 ? "copy" : "copies"} × {formatPeso(price.rate)} per page ={" "}
          {formatPeso(price.printing)}
          {price.binding > 0 && ` · binding ${formatPeso(price.binding)}`}
          {price.laminationRate !== null && ` · lamination ${price.laminationSheets} ${price.laminationSheets === 1 ? "sheet" : "sheets"} × ${formatPeso(price.laminationRate)} = ${formatPeso(price.lamination)}`}
        </p>
      )}

      <Textarea
        label="Special instructions (optional)"
        value={item.details.notes ?? ""}
        maxLength={LIMITS.notes}
        placeholder="e.g. Print pages 1 to 20 only, staple each copy"
        onChange={(e) => onDetails({ notes: e.target.value })}
      />

      {/* An add-on the shop stopped offering while this form was open */}
      {((o.binding && !addOns.binding) || (o.lamination && !addOns.lamination)) && (
        <p role="alert" className="flex items-center gap-2 rounded-lg bg-cancelled-tint p-3 text-sm text-cancelled">
          <CircleAlert size={20} aria-hidden className="shrink-0" />
          An add-on you picked is no longer offered.
          <button type="button" className="font-semibold underline" onClick={() => onChange({ binding: o.binding && Boolean(addOns.binding), lamination: o.lamination && Boolean(addOns.lamination), laminationSize: addOns.lamination ? o.laminationSize : null })}>
            Remove it
          </button>
        </p>
      )}

      {!price && !needsLaminationSize && !((o.binding && !addOns.binding) || (o.lamination && !addOns.lamination)) && (
        <p role="alert" className="flex gap-2 rounded-lg bg-cancelled-tint p-3 text-sm text-cancelled">
          <CircleAlert size={20} aria-hidden className="shrink-0" />
          We don&apos;t offer this size, paper and color together. Choose another paper type or size.
        </p>
      )}
    </article>
  );
}
