"use client";

import { useId } from "react";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { isImage } from "@/lib/files";
import { DEFAULT_CROP, LIMITS, type IdPhotoSize, type LineDetails, type PhotoCrop } from "@/lib/services";
import { useObjectUrl } from "@/lib/use-object-url";
import { IdPhotoPreview } from "./IdPhotoPreview";

type IdPhotoEditorProps = {
  size: IdPhotoSize;
  file: File | null;
  details: LineDetails;
  onDetails: (patch: Partial<LineDetails>) => void;
  showProblem: boolean;
};

// A labelled slider for zoom / position
function Slider({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-slate">
        {label}
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-11 w-full accent-blue" />
    </div>
  );
}

// 1×1 / 2×2 ID photo: with or without name tag, the name, and how the photo is framed.
// The preview uses the same drawing as the staff print sheet, so what the customer sees is what is printed.
export function IdPhotoEditor({ size, file, details: d, onDetails, showProblem }: IdPhotoEditorProps) {
  const url = useObjectUrl(file, Boolean(file && isImage(file.name)));
  const withTag = d.nameTag !== undefined;
  const crop: PhotoCrop = d.crop ?? DEFAULT_CROP;
  const setCrop = (patch: Partial<PhotoCrop>) => onDetails({ crop: { ...crop, ...patch } });
  const nameError = withTag && showProblem && d.nameTag!.trim().length < 2 ? "Enter the name to print." : undefined;

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border p-3 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <SegmentedControl
          label="Name tag"
          value={withTag ? "with" : "without"}
          // Switching off removes the name, so "without" never prints old text
          onChange={(v) => onDetails({ nameTag: v === "with" ? (d.nameTag ?? "") : undefined })}
          options={[
            { value: "without", label: "Without" },
            { value: "with", label: "With name tag" },
          ]}
        />
        {withTag && (
          <Input
            label="Name to print"
            value={d.nameTag ?? ""}
            maxLength={LIMITS.nameTag}
            autoComplete="name"
            placeholder="e.g. JUAN M. DELA CRUZ"
            hint={`Printed under the photo, exactly as typed. Up to ${LIMITS.nameTag} characters.`}
            error={nameError}
            onChange={(e) => onDetails({ nameTag: e.target.value })}
          />
        )}
        {url && (
          <div className="grid grid-cols-3 gap-3">
            <Slider label="Zoom" value={crop.zoom} min={1} max={3} step={0.05} onChange={(zoom) => setCrop({ zoom })} />
            <Slider label="Left / right" value={crop.x} min={0} max={100} step={1} onChange={(x) => setCrop({ x })} />
            <Slider label="Up / down" value={crop.y} min={0} max={100} step={1} onChange={(y) => setCrop({ y })} />
          </div>
        )}
      </div>

      <figure className="flex flex-col items-center gap-1.5">
        {url ? (
          <IdPhotoPreview src={url} size={size} nameTag={d.nameTag} crop={crop} width={{ px: 144 }} />
        ) : (
          <div className="flex size-36 items-center justify-center rounded border border-dashed border-[#b9c6da] p-3 text-center text-xs text-slate">
            Upload a JPG or PNG photo to see the preview
          </div>
        )}
        <figcaption className="text-xs text-slate">
          Preview · prints at {size === "1x1" ? "1 × 1" : "2 × 2"} in
        </figcaption>
      </figure>
    </div>
  );
}
