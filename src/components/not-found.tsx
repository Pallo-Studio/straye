import { buttonClass } from "@straye/ui";
import { Link } from "@tanstack/react-router";
import { AuthFrame } from "./auth-frame";

/** Router-wide fallback for addresses that don't exist. */
export function NotFound() {
  return (
    <AuthFrame title="Nothing here" subtitle="That address doesn't lead to a page." footer="Straye is invite only.">
      <Link to="/" className={buttonClass({ variant: "secondary", size: "lg", className: "w-full" })}>
        Go to Recents
      </Link>
    </AuthFrame>
  );
}
