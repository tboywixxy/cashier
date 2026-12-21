"use client";

import type { CSSProperties, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { LogOut } from "lucide-react";

export function SubmitButton({
  children,
  pendingLabel = "Saving…",
  disabled = false,
  className = "btn",
  style,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
}: {
  children: ReactNode;
  pendingLabel?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  "aria-describedby"?: string;
  "aria-label"?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      className={className}
      type="submit"
      style={style}
      disabled={disabled || pending}
      aria-busy={pending}
      aria-describedby={ariaDescribedBy}
      aria-label={ariaLabel}
      data-submit-button="true"
    >
      {pending && <span className="button-spinner" aria-hidden="true" />}
      {pending ? pendingLabel : children}
    </button>
  );
}

export function SignOutButton() {
  const { pending } = useFormStatus();
  return (
    <button
      className="dashboard-signout"
      type="submit"
      disabled={pending}
      aria-busy={pending}
      aria-label={pending ? "Signing out" : "Sign out"}
      data-submit-button="true"
    >
      {pending ? <span className="button-spinner" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />}
      <small>{pending ? "Signing out…" : "Sign out"}</small>
    </button>
  );
}
