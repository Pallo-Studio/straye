import { Button } from "@straye/ui";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { PasskeyIcon } from "~/components/icons";
import { authClient } from "~/lib/auth-client";
import { loadSession } from "~/lib/session";

export const Route = createFileRoute("/add-passkey")({
  beforeLoad: async ({ context }) => {
    const me = await loadSession(context.queryClient);
    if (!me) throw redirect({ to: "/sign-in" });
  },
  head: () => ({ meta: [{ title: "Add a passkey | Straye" }] }),
  component: AddPasskey,
});

function deviceName() {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  return "This device";
}

/** Offered right after joining, and from the account menu later. Skipping is fine: the password still works. */
function AddPasskey() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setBusy(true);
    setError(null);
    const result = await authClient.passkey.addPasskey({ name: deviceName() });
    setBusy(false);
    if (result?.error) {
      setError("The passkey wasn't saved. Try again, and pick this device or your password manager.");
      return;
    }
    await navigate({ to: "/" });
  }

  return (
    <AuthFrame
      title="Add a passkey"
      subtitle="Next time, sign in with your fingerprint or face. No password needed."
      narrow
      tight
      footer="You can add one later from your account menu."
    >
      <div className="flex w-full flex-col gap-3">
        <Button variant="primary" size="lg" className="w-full gap-2" onClick={add} disabled={busy}>
          <PasskeyIcon />
          {busy ? "Waiting for your device" : "Create a passkey"}
        </Button>
        {error && <FormError>{error}</FormError>}
      </div>
      <Button
        variant="ghost"
        className="h-9 w-full rounded-[12px]"
        onClick={() => navigate({ to: "/" })}
        disabled={busy}
      >
        Skip for now
      </Button>
    </AuthFrame>
  );
}
