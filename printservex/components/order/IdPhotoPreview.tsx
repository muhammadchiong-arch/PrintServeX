import { cn } from "@/lib/cn";
import { DEFAULT_CROP, ID_PHOTO_INCHES, type IdPhotoSize, type PhotoCrop } from "@/lib/services";

type IdPhotoPreviewProps = {
  src: string; // the uploaded photo (a browser object URL, or a short-lived storage link for staff)
  size: IdPhotoSize;
  nameTag?: string; // missing = without name tag
  crop?: PhotoCrop;
  // How wide to draw it: on screen in pixels, or "in" for the real printed size (staff print sheet)
  width: { px: number } | "in";
  className?: string;
};

// Business rule: with a name tag, the picture keeps its exact size (1×1 or 2×2 in). The name sits in a
// white strip at the bottom of that square, and the photo fills the rest. Never stretched: the photo is
// cropped to fit (object-fit: cover), and the customer chooses which part shows (zoom + position).
const TAG_HEIGHT = 0.22; // the name strip is 22 % of the picture's height

export function IdPhotoPreview({ src, size, nameTag, crop = DEFAULT_CROP, width, className }: IdPhotoPreviewProps) {
  const inches = ID_PHOTO_INCHES[size];
  const name = nameTag?.trim() ?? "";
  const hasTag = nameTag !== undefined;
  // Names over 18 letters use 2 lines; letters shrink to fit the width, so nothing is cut off
  // (cqw = % of the picture's width, so it's the same on screen and on paper)
  const lines = name.length > 18 ? 2 : 1;
  const fontCqw = Math.min(11, 92 / Math.max(1, Math.ceil(name.length / lines) * 0.56));

  return (
    <div
      className={cn("relative flex shrink-0 flex-col overflow-hidden bg-white outline outline-1 outline-[#cbd5e1] [container-type:inline-size]", className)}
      style={width === "in" ? { width: `${inches}in`, height: `${inches}in` } : { width: width.px, height: width.px }}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* eslint-disable-next-line @next/next/no-img-element -- a local or short-lived link, not a static image */}
        <img
          src={src}
          alt={hasTag ? `ID photo with name tag ${name}` : "ID photo"}
          className="absolute inset-0 size-full object-cover"
          style={{ objectPosition: `${crop.x}% ${crop.y}%`, transform: `scale(${crop.zoom})`, transformOrigin: `${crop.x}% ${crop.y}%` }}
          draggable={false}
        />
      </div>
      {hasTag && (
        <div className="flex shrink-0 items-center justify-center bg-white px-[3cqw]" style={{ height: `${TAG_HEIGHT * 100}%` }}>
          <span className="line-clamp-2 block w-full text-center font-sans font-bold leading-[1.05] text-black [overflow-wrap:anywhere]" style={{ fontSize: `${fontCqw}cqw` }}>
            {name || "Your name"}
          </span>
        </div>
      )}
    </div>
  );
}
