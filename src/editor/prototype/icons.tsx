import type { Trigger } from "@straye/doc";
import type { ReactNode } from "react";

// Prototyping glyphs, drawn like the editor's (outline strokes on a 24 grid, currentColor).

function Glyph({ size = 14, children, fill }: { size?: number; children: ReactNode; fill?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? "currentColor" : "none"}
      stroke={fill ? "none" : "currentColor"}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = ({ size = 14, filled = false }: { size?: number; filled?: boolean }) => (
  <Glyph size={size} fill={filled}>
    <path d="M7 4.5v15l12-7.5z" />
  </Glyph>
);

export const ClickIcon = ({ size = 12 }: { size?: number }) => (
  <Glyph size={size} fill>
    <path d="M8 3v12.5l3.2-3.2 2.8 6.2 2.4-1.1-2.8-6.1H18z" />
  </Glyph>
);

export const HoverIcon = ({ size = 12 }: { size?: number }) => (
  <Glyph size={size}>
    <circle cx="12" cy="12" r="7.5" strokeDasharray="3 3.2" />
  </Glyph>
);

export const PressIcon = ({ size = 12 }: { size?: number }) => (
  <Glyph size={size}>
    <circle cx="12" cy="12" r="7.5" />
    <circle cx="12" cy="12" r="3" fill="currentColor" />
  </Glyph>
);

export const DelayIcon = ({ size = 12 }: { size?: number }) => (
  <Glyph size={size}>
    <circle cx="12" cy="13" r="8" />
    <path d="M12 9v4l2.5 2.5M10 3h4" />
  </Glyph>
);

export const KeyIcon = ({ size = 12 }: { size?: number }) => (
  <Glyph size={size}>
    <rect x="3" y="6" width="18" height="12" rx="3" />
    <path d="M7 14h10" />
  </Glyph>
);

export const RestartIcon = ({ size = 13 }: { size?: number }) => (
  <Glyph size={size}>
    <path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5" />
  </Glyph>
);

export const CommentIcon = ({ size = 14 }: { size?: number }) => (
  <Glyph size={size}>
    <path d="M5 19V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9z" />
  </Glyph>
);

export const LinkToolIcon = ({ size = 16 }: { size?: number }) => (
  <Glyph size={size}>
    <circle cx="6" cy="17" r="2.5" />
    <path d="M8.5 17C14 17 11 7 17.5 7" />
    <path d="M15 4.5 18 7l-3 2.5" />
  </Glyph>
);

export const ArrowIcon = ({
  direction,
  size = 12,
}: {
  direction: "left" | "right" | "top" | "bottom";
  size?: number;
}) => {
  const d = {
    left: "M19 12H5M11 6l-6 6 6 6",
    right: "M5 12h14M13 6l6 6-6 6",
    top: "M12 19V5M6 11l6-6 6 6",
    bottom: "M12 5v14M6 13l6 6 6-6",
  }[direction];
  return (
    <Glyph size={size}>
      <path d={d} />
    </Glyph>
  );
};

/** An embed's event: a spark. */
export const EmbedEventIcon = ({ size = 13 }: { size?: number }) => (
  <Glyph size={size}>
    <path d="M13 3 6 13h5l-1 8 7-10h-5z" />
  </Glyph>
);

export function TriggerIcon({ trigger, size }: { trigger: Trigger; size?: number }) {
  switch (trigger.type) {
    case "click":
      return <ClickIcon size={size} />;
    case "hover":
      return <HoverIcon size={size} />;
    case "press":
      return <PressIcon size={size} />;
    case "afterDelay":
      return <DelayIcon size={size} />;
    case "key":
      return <KeyIcon size={size} />;
    case "embedEvent":
      return <EmbedEventIcon size={size} />;
  }
}
