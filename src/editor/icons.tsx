import type { ReactNode } from "react";

// Editor glyphs, drawn to the 03 Editor boards: outline strokes on a 24 grid, colour from currentColor.

function Glyph({ size = 16, stroke = 1.8, children }: { size?: number; stroke?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

type P = { size?: number; stroke?: number };

export const MoveToolIcon = ({ size = 16 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
    <path
      d="M5 3l14 8-6 1.5L10 19z"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinejoin="round"
    />
  </svg>
);
export const HandIcon = ({ size = 17, stroke = 1.7 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12" />
    <path d="M11 11V4a1.5 1.5 0 0 1 3 0v7" />
    <path d="M14 11V5.5a1.5 1.5 0 0 1 3 0V13" />
    <path d="M17 9.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2a6 6 0 0 1-4.6-2.2L4.3 15a1.6 1.6 0 0 1 2.5-2L8 14.5" />
  </Glyph>
);
export const FrameIcon = ({ size = 16, stroke = 1.7 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M8 3v18M16 3v18M3 8h18M3 16h18" />
  </Glyph>
);
export const RectangleIcon = ({ size = 16, stroke = 1.7 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="4" y="4" width="16" height="16" rx="1.5" />
  </Glyph>
);
// 03 Editor tool rail, "Tool / Pen".
export const PenToolIcon = ({ size = 16, stroke = 1.7 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M12 19l7-7 3 3-7 7z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z" />
    <path d="M2 2l7.6 7.6" />
    <circle cx="11" cy="11" r="2" />
  </Glyph>
);
export const ImageIcon = ({ size = 16, stroke = 1.7 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="m21 16-5-5-9 9" />
  </Glyph>
);
export const TextGlyph = ({ size = 15 }: { size?: number }) => (
  <span
    className="shrink-0 font-sans font-semibold tracking-normal"
    style={{ fontSize: size, lineHeight: 1 }}
    aria-hidden
  >
    Aa
  </span>
);
export const PlusIcon = ({ size = 14, stroke = 1.8 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
);
export const MinusIcon = ({ size = 14, stroke = 1.8 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M5 12h14" />
  </Glyph>
);
export const CloseIcon = ({ size = 12, stroke = 2 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Glyph>
);
export const ChevronDown = ({ size = 10, stroke = 2.4 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);
export const ChevronRight = ({ size = 10, stroke = 2.4 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="m9 6 6 6-6 6" />
  </Glyph>
);
export const PageIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M6 3h8l4 4v14H6z" />
    <path d="M14 3v4h4" />
  </Glyph>
);
/** The glyphs a page can show in the pages list (@straye/doc PAGE_ICONS); anything else is the plain page. */
const PAGE_GLYPHS: Record<string, ReactNode> = {
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z" />,
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h12l-2.5 4.5L17 13H5" />
    </>
  ),
  bolt: <path d="M13 3L5 13.5h6.5L10.5 21 19 10.5h-6.5z" />,
  heart: <path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z" />,
  check: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.5l2.5 2.5 4.5-5" />
    </>
  ),
  archive: (
    <>
      <path d="M3.5 5h17v4h-17z" />
      <path d="M5 9v10h14V9" />
      <path d="M10 13h4" />
    </>
  ),
  draft: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
};
export const PageGlyph = ({ icon, size = 13 }: P & { icon?: string }) => {
  const glyph = icon ? PAGE_GLYPHS[icon] : undefined;
  return glyph ? <Glyph size={size}>{glyph}</Glyph> : <PageIcon size={size} />;
};
export const RowsIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </Glyph>
);
export const ColumnsIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M6 4v16M12 4v16M18 4v16" />
  </Glyph>
);
export const SvgIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 18c3-9 5-12 8-12s5 3 8 12" />
    <circle cx="4" cy="18" r="1.5" />
    <circle cx="20" cy="18" r="1.5" />
  </Glyph>
);
export const EyeIcon = ({ size = 14 }: P) => (
  <Glyph size={size}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.8" />
  </Glyph>
);
export const EyeOffIcon = ({ size = 14 }: P) => (
  <Glyph size={size}>
    <path d="M3 3l18 18" />
    <path d="M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.7M6.2 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.2-1" />
    <path d="M9.9 9.9a2.8 2.8 0 0 0 4 4" />
  </Glyph>
);
export const LockIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
  </Glyph>
);
export const UnlockIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7.5a4 4 0 0 1 7.7-1.5" />
  </Glyph>
);
export const SunIcon = ({ size = 12 }: P) => (
  <Glyph size={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Glyph>
);
export const MoonIcon = ({ size = 12 }: P) => (
  <Glyph size={size}>
    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />
  </Glyph>
);
export const SearchIcon = ({ size = 14 }: P) => (
  <Glyph size={size}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4.2-4.2" />
  </Glyph>
);
/** Four circles: the tokens mark on colour fields. */
export const TokensIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <circle cx="7.5" cy="7.5" r="3.2" />
    <circle cx="16.5" cy="7.5" r="3.2" />
    <circle cx="7.5" cy="16.5" r="3.2" />
    <circle cx="16.5" cy="16.5" r="3.2" />
  </Glyph>
);
export const LinkIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Glyph>
);
export const AngleIcon = ({ size = 11 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M5 19h14M5 19 16 6" />
    <path d="M10 19a5 5 0 0 0-1.6-3.7" />
  </Glyph>
);
export const GapIcon = ({ size = 12 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M4 4v16M20 4v16M8 12h8M8 12l2-2M8 12l2 2M16 12l-2-2M16 12l-2 2" />
  </Glyph>
);
export const PaddingIcon = ({ size = 12 }: P) => (
  <Glyph size={size} stroke={2}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <rect x="8" y="8" width="8" height="8" rx="1" />
  </Glyph>
);
export const LineHeightIcon = ({ size = 12 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M4 4h16M4 20h16M12 8v8" />
  </Glyph>
);
export const OpacityIcon = ({ size = 11 }: P) => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="shrink-0">
    <rect x="0.75" y="0.75" width="10.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M1 1h5v5H1zM6 6h5v5H6z" fill="currentColor" opacity="0.55" />
  </svg>
);
export const CornersIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 10V7a3 3 0 0 1 3-3h3M14 4h3a3 3 0 0 1 3 3v3M20 14v3a3 3 0 0 1-3 3h-3M10 20H7a3 3 0 0 1-3-3v-3" />
  </Glyph>
);
export const AlignLeftIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M4 12h10M4 18h13" />
  </Glyph>
);
export const AlignCenterIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M7 12h10M5.5 18h13" />
  </Glyph>
);
export const AlignRightIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M10 12h10M7 18h13" />
  </Glyph>
);
export const AlignJustifyIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </Glyph>
);
export const AlignTopIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 4h16M9 8v12M15 8v7" />
  </Glyph>
);
export const AlignMiddleIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 12h16M9 5v14M15 8v8" />
  </Glyph>
);
export const AlignBottomIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 20h16M9 4v12M15 9v7" />
  </Glyph>
);
export const WrapIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M4 18h5" />
    <path d="m15 16-2 2 2 2" />
  </Glyph>
);
export const CheckIcon = ({ size = 12 }: P) => (
  <Glyph size={size} stroke={2.6}>
    <path d="m5 12 5 5 9-10" />
  </Glyph>
);
export const KeyboardIcon = ({ size = 14 }: P) => (
  <Glyph size={size}>
    <rect x="2.5" y="6" width="19" height="12" rx="2" />
    <path d="M6.5 10h1M10.5 10h1M14.5 10h1M8 14h8" />
  </Glyph>
);
export const UndoIcon = ({ size = 14 }: P) => (
  <Glyph size={size}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </Glyph>
);
export const DotsIcon = ({ size = 14 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0" fill="currentColor">
    <circle cx="5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
  </svg>
);
export const GlobeIcon = ({ size = 15 }: P) => (
  <Glyph size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </Glyph>
);

/** Six dots: drag to reorder a row. */
export const GripIcon = ({ size = 12 }: P) => (
  <svg width={size} height={size} viewBox="0 0 12 12" fill="currentColor" aria-hidden className="shrink-0">
    <circle cx="4" cy="2.5" r="1" />
    <circle cx="8" cy="2.5" r="1" />
    <circle cx="4" cy="6" r="1" />
    <circle cx="8" cy="6" r="1" />
    <circle cx="4" cy="9.5" r="1" />
    <circle cx="8" cy="9.5" r="1" />
  </svg>
);

// 11 Responsive and grid: a grid frame in the layers, and the breakpoint devices.
export const GridLayoutIcon = ({ size = 13, stroke = 1.8 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="4" y="4" width="7" height="7" rx="1" />
    <rect x="13" y="4" width="7" height="7" rx="1" />
    <rect x="4" y="13" width="7" height="7" rx="1" />
    <rect x="13" y="13" width="7" height="7" rx="1" />
  </Glyph>
);
export const DesktopIcon = ({ size = 14, stroke = 2 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M9 20h6" />
  </Glyph>
);
export const TabletIcon = ({ size = 14, stroke = 2 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="5" y="3" width="14" height="18" rx="2" />
  </Glyph>
);
export const PhoneIcon = ({ size = 14, stroke = 2 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <rect x="7" y="3" width="10" height="18" rx="2" />
  </Glyph>
);
export const ResetIcon = ({ size = 12, stroke = 2 }: P) => (
  <Glyph size={size} stroke={stroke}>
    <path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4" />
  </Glyph>
);
