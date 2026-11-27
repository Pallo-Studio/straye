import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { type ReactNode, useEffect, useState } from "react";

// Light and dark. The choice lives in localStorage; "system" (the default) follows the device. The resolved theme is
// written to <html data-theme>, which the tokens read. Same key as the marketing site, so a choice carries between Straye apps
// on one origin family.

export type ThemePref = "system" | "light" | "dark";

const KEY = "straye-theme";

/** Runs in <head> before first paint, so a dark visitor never sees a white flash. Mirrors applyTheme(). */
export const themeBootScript = `(function(){try{var d=document.documentElement;var p=localStorage.getItem("${KEY}");var dark=p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);d.dataset.theme=dark?"dark":"light"}catch(e){}})()`;

export function readThemePref(): ThemePref {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function prefersDark() {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && prefersDark());
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function saveThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    // Private mode or blocked storage: the choice holds for this page view only.
  }
  applyTheme(pref);
}

const glyph = (children: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
    {children}
  </svg>
);

const options: { value: ThemePref; label: string; icon: ReactNode }[] = [
  {
    value: "system",
    label: "Match device",
    icon: glyph(
      <>
        <rect x="3" y="4" width="18" height="12" rx="2.5" />
        <path d="M8.5 20h7M12 16v4" strokeLinecap="round" />
      </>,
    ),
  },
  {
    value: "light",
    label: "Light",
    icon: glyph(
      <>
        <circle cx="12" cy="12" r="4" />
        <path
          d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"
          strokeLinecap="round"
        />
      </>,
    ),
  },
  {
    value: "dark",
    label: "Dark",
    icon: glyph(<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" strokeLinejoin="round" />),
  },
];

/** System, Light or Dark, as three small icon buttons on a track. Remembered per browser. */
export function ThemeSwitch() {
  // The server can't know the stored choice, so render "system" first and read the real one after mount.
  const [pref, setPref] = useState<ThemePref>("system");

  useEffect(() => {
    setPref(readThemePref());
  }, []);

  // While following the device, follow it live too.
  useEffect(() => {
    if (pref !== "system") return;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => applyTheme("system");
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [pref]);

  return (
    <ToggleGroup
      aria-label="Colour theme"
      value={[pref]}
      onValueChange={(next) => {
        const picked = next[0] as ThemePref | undefined;
        if (!picked) return;
        setPref(picked);
        saveThemePref(picked);
      }}
      className="inline-flex w-fit gap-0.5 rounded-pill bg-tray p-[3px] shadow-ring"
    >
      {options.map((o) => (
        <Toggle
          key={o.value}
          value={o.value}
          aria-label={o.label}
          title={o.label}
          className="grid size-7 cursor-pointer place-items-center rounded-pill text-text-2 transition-[background,box-shadow,color] duration-150 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent data-[pressed]:bg-control data-[pressed]:text-text data-[pressed]:shadow-secondary"
        >
          {o.icon}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
