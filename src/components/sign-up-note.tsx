import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

/** The auth screens' footer line: a way to make an account where sign-up is open, else that Straye is invite only. */
export function SignUpNote() {
  const mode = useQuery(api.onboarding.signUpMode, {});
  if (mode?.open === false) return <>Straye is invite only.</>;
  return (
    <>
      New to Straye?{" "}
      <Link to="/sign-up" className="text-text hover:underline">
        Create an account
      </Link>
    </>
  );
}
