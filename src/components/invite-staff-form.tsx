"use client";

import { useActionState, useState } from "react";
import { createTestInviteLink, inviteStaff, type TestInviteState } from "@/app/actions";
import { Field, Select } from "@/components/ui";
import { useFormStatus } from "react-dom";

const initialState: TestInviteState = { link: null, error: null };

function InviteButtons({ testLinksEnabled }: { testLinksEnabled: boolean }) {
  const { pending } = useFormStatus();
  return <div className="field invite-submit invite-actions">
    <button className="btn" type="submit" formAction={inviteStaff} disabled={pending}>{pending ? "Working…" : "Send email invite"}</button>
    {testLinksEnabled && <button className="btn secondary" type="submit" disabled={pending}>Create test link</button>}
  </div>;
}

export function InviteStaffForm({ testLinksEnabled }: { testLinksEnabled: boolean }) {
  const [state, createLink] = useActionState(createTestInviteLink, initialState);
  const [copied, setCopied] = useState(false);

  async function copyLink() {
    if (!state.link) return;
    try {
      await navigator.clipboard.writeText(state.link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="stack">
      <form action={testLinksEnabled ? createLink : inviteStaff} className="invite-form">
        <Field label="Full name" name="full_name" required />
        <Field label="Email" name="email" type="email" required />
        <Select
          label="Role"
          name="role"
          options={[
            { value: "company_admin", label: "Company admin" },
            { value: "confirmer", label: "Confirmer" },
            { value: "cashier", label: "Cashier" },
          ]}
        />
        <InviteButtons testLinksEnabled={testLinksEnabled} />
      </form>
      {state.error && <p className="form-warning" role="alert">{state.error}</p>}
      {state.link && (
        <div className="test-invite-link" role="status">
          <strong>Test invitation ready</strong>
          <p>Share this one-time link privately with the tester who controls the email address. Anyone with the link can activate this account. Use email invitations for real staff.</p>
          <div className="inline">
            <input aria-label="One-time test invitation link" value={state.link} readOnly onFocus={(event) => event.target.select()} />
            <button className="btn secondary small" type="button" onClick={copyLink}>{copied ? "Copied" : "Copy link"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
