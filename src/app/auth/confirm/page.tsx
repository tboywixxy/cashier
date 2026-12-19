"use client";

import { createBrowserClient } from "@supabase/ssr";
import { useEffect, useRef } from "react";
import { Brand } from "@/components/ui";
import { completeAuthCallback } from "@/lib/auth-callback.mjs";

export default function ConfirmAuth() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    async function confirm() {
      const callbackUrl = window.location.href;
      try {
        // Remove credentials before creating the browser client: @supabase/ssr
        // auto-detects URL sessions and can otherwise consume a PKCE code twice.
        window.history.replaceState(null, "", window.location.pathname);
        const supabase = createBrowserClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        );
        const destination = await completeAuthCallback(supabase.auth, callbackUrl);
        window.location.replace(destination);
      } catch {
        window.location.replace(
          "/login?error=The%20link%20is%20invalid%20or%20expired",
        );
      }
    }

    void confirm();
  }, []);

  return (
    <main className="authwrap">
      <div className="authcard">
        <Brand />
        <h1>Confirming your account</h1>
        <p className="muted">Checking your authentication link…</p>
      </div>
    </main>
  );
}
