"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";

export function Toast({
  error,
  success,
}: {
  error?: string;
  success?: string;
}) {
  const message = error || success;
  const [hiddenMessage, setHiddenMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!message) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("error") || url.searchParams.has("success")) {
      url.searchParams.delete("error");
      url.searchParams.delete("success");
      url.searchParams.delete("notice_id");
      window.history.replaceState(window.history.state, "", url);
    }
    const timer = window.setTimeout(() => setHiddenMessage(message), error ? 12000 : 6000);
    return () => window.clearTimeout(timer);
  }, [message, error]);

  if (!message || message === hiddenMessage) return null;
  return (
    <div className={`app-toast ${error ? "app-toast-error" : "app-toast-success"}`} role={error ? "alert" : "status"}>
      {error ? <AlertCircle size={21} aria-hidden="true" /> : <CheckCircle2 size={21} aria-hidden="true" />}
      <span>{message}</span>
      <button type="button" className="app-toast-close" onClick={() => setHiddenMessage(message)} aria-label="Dismiss notification">
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}
