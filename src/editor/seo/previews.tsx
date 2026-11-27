import type { ResolvedSeo } from "@straye/doc";
import { cn } from "@straye/ui";
import type { ReactNode } from "react";

// How a page shows where people find it: a Google result and the link cards X, LinkedIn, Facebook and iMessage
// draw. Each is drawn the way that service lays it out (sizes, cut offs and colours), from the page's resolved SEO,
// so the designer sees what gets cut before it ships.

export type Platform = "x" | "linkedin" | "facebook" | "imessage";

export const PLATFORMS: { value: Platform; label: string }[] = [
  { value: "x", label: "X" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "facebook", label: "Facebook" },
  { value: "imessage", label: "iMessage" },
];

/** The host the page lives on, from its canonical URL. */
export function hostOf(seo: ResolvedSeo): string {
  try {
    return seo.canonical ? new URL(seo.canonical).host : "";
  } catch {
    return "";
  }
}

/** Cut at a word near `max` characters, with an ellipsis, as the services do. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const space = slice.lastIndexOf(" ");
  return `${(space > max * 0.6 ? slice.slice(0, space) : slice).replace(/[\s,.;:]+$/, "")} ...`;
}

function breadcrumb(seo: ResolvedSeo): string {
  const host = hostOf(seo) || "example.com";
  const parts = seo.path.split("/").filter(Boolean);
  return [`https://${host}`, ...parts].join(" › ");
}

export function GooglePreview({ seo, favicon }: { seo: ResolvedSeo; favicon?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-[12px] bg-white px-4 py-3.5 shadow-[0_0_0_1px_var(--color-line-soft)] [font-family:Arial,sans-serif]">
      <div className="flex items-center gap-2">
        <span className="flex size-[26px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#F1F3F4]">
          {favicon ? <img src={favicon} alt="" className="size-[18px] object-contain" /> : <GlobeGlyph />}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] leading-[18px] text-[#202124]">
            {seo.siteName || hostOf(seo) || "Your site"}
          </span>
          <span className="truncate text-[12px] leading-4 text-[#4D5156]">{breadcrumb(seo)}</span>
        </span>
      </div>
      <span className="pt-1 text-[20px] leading-[26px] text-[#1A0DAB]">{cut(seo.title, 60)}</span>
      <span className="line-clamp-2 text-[14px] leading-[22px] text-[#4D5156]">
        {seo.description ? (
          cut(seo.description, 160)
        ) : (
          <span className="italic">No description: Google picks a snippet from the page.</span>
        )}
      </span>
      {seo.robots?.includes("noindex") && (
        <span className="pt-1 text-xs leading-4 text-danger-text">noindex: this page won't show in results.</span>
      )}
    </div>
  );
}

function GlobeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="#5F6368" strokeWidth="1.8" />
      <path
        d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"
        fill="none"
        stroke="#5F6368"
        strokeWidth="1.8"
      />
    </svg>
  );
}

/** The card's picture at 1.91:1, or a placeholder saying there is none. */
function CardImage({ url, className, children }: { url: string | null; className?: string; children?: ReactNode }) {
  return (
    <div className={cn("relative aspect-[1.91/1] w-full overflow-hidden bg-[#E8EAED]", className)}>
      {url ? (
        <img src={url} alt="" className="absolute inset-0 size-full object-cover" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-xs leading-4 text-[#6B7280]">
          No social image
        </span>
      )}
      {children}
    </div>
  );
}

export function SocialPreview({ seo, platform }: { seo: ResolvedSeo; platform: Platform }) {
  const image = seo.image?.url ?? null;
  const host = hostOf(seo) || "example.com";
  if (platform === "x") {
    if (!image)
      return (
        <div className="flex overflow-hidden rounded-[16px] bg-white shadow-[0_0_0_1px_#CFD9DE] [font-family:system-ui,sans-serif]">
          <div className="flex size-[120px] shrink-0 items-center justify-center bg-[#F7F9F9] text-xs text-[#536471]">
            No image
          </div>
          <div className="flex min-w-0 flex-col justify-center gap-0.5 px-3">
            <span className="text-[13px] leading-4 text-[#536471]">{host}</span>
            <span className="truncate text-[15px] leading-5 text-[#0F1419]">{cut(seo.socialTitle, 70)}</span>
            <span className="line-clamp-2 text-[13px] leading-4 text-[#536471]">{seo.socialDescription}</span>
          </div>
        </div>
      );
    return (
      <div className="flex flex-col gap-1 [font-family:system-ui,sans-serif]">
        <div className="overflow-hidden rounded-[16px] shadow-[0_0_0_1px_#CFD9DE]">
          <CardImage url={image}>
            <span className="absolute bottom-2.5 left-2.5 max-w-[calc(100%-20px)] truncate rounded-[4px] bg-black/75 px-1.5 py-0.5 text-[13px] leading-[17px] text-white">
              {cut(seo.socialTitle, 70)}
            </span>
          </CardImage>
        </div>
        <span className="text-[13px] leading-4 text-[#536471]">From {host}</span>
      </div>
    );
  }
  if (platform === "linkedin")
    return (
      <div className="overflow-hidden rounded-[8px] bg-white shadow-[0_0_0_1px_#E0DFDC] [font-family:system-ui,sans-serif]">
        <CardImage url={image} />
        <div className="flex flex-col gap-1 bg-[#EEF3F8] px-3 py-2">
          <span className="line-clamp-2 text-[14px] leading-[18px] font-semibold text-[#191919]">
            {cut(seo.socialTitle, 110)}
          </span>
          <span className="text-[12px] leading-4 text-[#666666]">{host}</span>
        </div>
      </div>
    );
  if (platform === "facebook")
    return (
      <div className="overflow-hidden bg-white shadow-[0_0_0_1px_#DADDE1] [font-family:Helvetica,Arial,sans-serif]">
        <CardImage url={image} />
        <div className="flex flex-col gap-0.5 bg-[#F0F2F5] px-3 py-2.5">
          <span className="text-[12px] leading-4 tracking-[0.02em] text-[#65676B] uppercase">{host}</span>
          <span className="line-clamp-1 text-[16px] leading-5 font-semibold text-[#050505]">
            {cut(seo.socialTitle, 88)}
          </span>
          <span className="line-clamp-1 text-[14px] leading-5 text-[#65676B]">{seo.socialDescription}</span>
        </div>
      </div>
    );
  return (
    <div className="flex justify-end">
      <div className="w-[300px] overflow-hidden rounded-[18px] bg-[#E9E9EB] [font-family:-apple-system,system-ui,sans-serif]">
        {image && <CardImage url={image} />}
        <div className="flex flex-col px-3 py-2">
          <span className="line-clamp-2 text-[14px] leading-[18px] font-semibold text-black">
            {cut(seo.socialTitle, 80)}
          </span>
          <span className="text-[13px] leading-[17px] text-[#8E8E93]">{host}</span>
        </div>
      </div>
    </div>
  );
}
