"use client";

import { inviteStaff } from "@/app/actions";
import { Field, Select } from "@/components/ui";
import { useFormStatus } from "react-dom";

function InviteButtons() {
  const { pending } = useFormStatus();
  return <div className="field invite-submit invite-actions">
    <button className="btn" type="submit" disabled={pending}>{pending && <span className="button-spinner" aria-hidden="true" />}{pending ? "Sending invite…" : "Send email invite"}</button>
    {/* Create test link button is intentionally commented out. */}
  </div>;
}

export function InviteStaffForm() {
  return <div className="stack">
    <form action={inviteStaff} className="invite-form" data-managed-submit>
      <Field label="Full name" name="full_name" required />
      <Field label="Email" name="email" type="email" required />
      <Select label="Role" name="role" options={[
        { value: "company_admin", label: "Company admin" },
        { value: "confirmer", label: "Confirmer" },
        { value: "cashier", label: "Cashier" },
      ]} />
      <InviteButtons />
    </form>
  </div>;
}
