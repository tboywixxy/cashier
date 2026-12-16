"use client";

import { createBrowserClient } from "@supabase/ssr";
import { useEffect, useRef } from "react";
import { Brand } from "@/components/ui";

export default function ConfirmAuth() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    async function confirm() {
      const query = new URLSearchParams(window.location.search);
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const tokenHash = query.get("token_hash");
      const type = query.get("type");
      const code = query.get("code");
      const accessToken = fragment.get("access_token");
      const refreshToken = fragment.get("refresh_token");
      const supabase = createBrowserClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      );

      try {
        if (tokenHash && (type === "invite" || type === "recovery")) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type,
          });
          if (error) throw error;
        } else if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (accessToken && refreshToken) {
          // Supabase's default email templates return the session in the URL
          // fragment, which a server route cannot read.
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        } else {
          throw new Error("Missing invitation or recovery token");
        }

        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) throw error ?? new Error("No user session");
        window.history.replaceState(null, "", window.location.pathname);
        window.location.replace("/set-password");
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
        <h1>Setting up your account</h1>
        <p className="muted">Checking your invitation or reset link…</p>
      </div>
    </main>
  );
}
