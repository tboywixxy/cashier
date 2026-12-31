"use client";

import { inviteStaff } from "@/app/actions";
import { PasswordInput } from "@/components/password-input";
import { Field, Select } from "@/components/ui";
import { useFormStatus } from "react-dom";
import { useState } from "react";

function InviteButtons() {
  const { pending } = useFormStatus();
  return <div className="field invite-submit invite-actions">
    <button className="btn" type="submit" disabled={pending} aria-busy={pending} data-submit-button="true">{pending && <span className="button-spinner" aria-hidden="true" />}{pending ? "Adding member…" : "Add member"}</button>
  </div>;
}

export function InviteStaffForm() {
  const [role, setRole] = useState("company_admin");
  return <div className="stack">
    <form action={inviteStaff} className="invite-form" data-managed-submit>
      <Field label="Full name" name="full_name" required />
      <Field label="Email" name="email" type="email" required />
      <div onChange={event => { if (event.target instanceof HTMLSelectElement) setRole(event.target.value); }}><Select label="Role" name="role" options={[
        { value: "company_admin", label: "Admin" },
        { value: "confirmer", label: "Confirmer" },
        { value: "cashier", label: "Cashier" },
      ]} /></div>
      {role === "company_admin" && <div className="field"><PasswordInput id="staff-password" name="password" label="Password (optional)" minLength={12} maxLength={200} autoComplete="new-password" required={false} /></div>}
      <InviteButtons />
      {role === "company_admin" && <p className="tiny invite-password-help">Use at least 12 characters. If left blank, set the admin&apos;s initial password later under Members.</p>}
    </form>
  </div>;
}
