"use client";

import { useState } from "react";
import { acknowledge } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";

export function AllocationResponse({ allocationId }: { allocationId: string }) {
  const [status, setStatus] = useState<"received" | "difference" | null>(null);

  return (
    <form action={acknowledge} className="guided-form allocation-response">
      <input type="hidden" name="allocation_id" value={allocationId} />
      <p className="form-step-title">Did you receive this amount?</p>
      <div className="choice-grid">
        <label className={`choice-card${status === "received" ? " selected" : ""}`}>
          <input type="radio" name="status" value="received" required checked={status === "received"} onChange={() => setStatus("received")} />
          <span><strong>Yes, received in full</strong><small>The amount shown matches what I received.</small></span>
        </label>
        <label className={`choice-card${status === "difference" ? " selected" : ""}`}>
          <input type="radio" name="status" value="difference" required checked={status === "difference"} onChange={() => setStatus("difference")} />
          <span><strong>There is a difference</strong><small>Tell your team what was different.</small></span>
        </label>
      </div>
      {status === "difference" && (
        <div className="field">
          <label htmlFor={`difference-${allocationId}`}>What amount did you receive?</label>
          <textarea id={`difference-${allocationId}`} name="note" required placeholder="Example: I received 4,800 instead of 5,000." />
        </div>
      )}
      <SubmitButton className="btn small" pendingLabel="Saving response…" disabled={!status}>Save response</SubmitButton>
    </form>
  );
}
