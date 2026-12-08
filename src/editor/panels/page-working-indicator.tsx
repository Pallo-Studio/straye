import { usePresenceValue } from "../presence";

/** A CSS-only activity cue: no frame loop competing with the work on the canvas. */
export function PageWorkingIndicator({ pageId }: { pageId: string }) {
  const label = usePresenceValue((presence) => presence.pageWork.get(pageId), undefined);
  if (!label) return null;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="page-working-robot ml-auto flex size-5 shrink-0 items-center justify-center text-[#8B5CF6] dark:text-[#B99AFF]"
      data-page-working={pageId}
    >
      <WorkingRobot size={18} />
    </span>
  );
}

/** The working robot: it bobs and blinks while motion is allowed (app.css), in the colour of the text around it. */
export function WorkingRobot({ size, stroke = 1.7 }: { size: number; stroke?: number }) {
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
      aria-hidden="true"
    >
      <g className="page-working-robot-head">
        <path d="M12 4V2M3 11H2v4h1m18-4h1v4h-1" />
        <rect x="4" y="6" width="16" height="14" rx="4" />
        <g className="page-working-robot-eyes">
          <path d="M9 11v2m6-2v2" />
        </g>
        <path d="M9 16h6" />
      </g>
    </svg>
  );
}
