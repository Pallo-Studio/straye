import { useEffect, useState } from "react";

const REFRESH_MS = 5 * 60 * 1000;

/** The Convex HTTP action that finds a website's icon (convex/lib/projectIcons.ts). */
const ICON_ROUTE = `${((import.meta.env.VITE_CONVEX_SITE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "")}/project-icon`;

/** The current refresh window: the same for every icon and every mount inside it, so the browser's cache answers. */
const windowNow = () => Math.floor(Date.now() / REFRESH_MS);

/**
 * Recheck the site's icon once per refresh window, while open and when the window regains focus. Every icon shares
 * the window's number in its URL, so remounting the sidebar or opening a project reuses the cached icon instead of
 * asking the site again; a changed favicon shows up within five minutes.
 */
export function ProjectIcon({
  name,
  domain,
  imageUrl,
  size = 24,
}: {
  name: string;
  domain?: string | null;
  imageUrl?: string | null;
  size?: number;
}) {
  const [revision, setRevision] = useState(windowNow);
  const [failed, setFailed] = useState<string[]>([]);
  useEffect(() => {
    if (!domain || imageUrl) return;
    // Failed sources carry their window in the URL, so a new window tries every source afresh.
    const refresh = () => setRevision(windowNow());
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [domain, imageUrl]);
  const sources = domain
    ? [
        `${ICON_ROUTE}?domain=${encodeURIComponent(domain)}&refresh=${revision}`,
        `${ICON_ROUTE}?domain=${encodeURIComponent(domain)}&candidate=1&refresh=${revision}`,
        `${ICON_ROUTE}?domain=${encodeURIComponent(domain)}&candidate=2&refresh=${revision}`,
        `https://${domain}/favicon.ico?straye_refresh=${revision}`,
        `https://${domain}/favicon.svg?straye_refresh=${revision}`,
        `https://${domain}/favicon.png?straye_refresh=${revision}`,
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64&straye_refresh=${revision}`,
      ]
    : [];
  const source = imageUrl && !failed.includes(imageUrl) ? imageUrl : sources.find((url) => !failed.includes(url));
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className="relative grid shrink-0 place-items-center overflow-hidden rounded-[6px] bg-card text-[12px] font-semibold text-text-2 shadow-ring"
    >
      {name.trim().charAt(0).toUpperCase()}
      {source && (
        <img
          key={source}
          src={source}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailed((current) => [...current, source])}
          className="absolute inset-0 size-full bg-card object-contain p-0.5"
        />
      )}
    </span>
  );
}
