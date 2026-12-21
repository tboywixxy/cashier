"use client";

import { useEffect, useRef } from "react";
import { consumeSavedAllocation } from "@/lib/allocation-request-state.mjs";

// Keep the same key across a lost response or an error-page retry in this tab.
export function AllocationRequestId({ actorId, date, kind = "allocation", scope = "" }: { actorId: string; date: string; kind?: "allocation" | "funding"; scope?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const key = `${kind}-request:${actorId}:${date}${scope ? `:${scope}` : ""}`;
    try {
      const url = new URL(window.location.href);
      if (consumeSavedAllocation(sessionStorage, key, url)) {
        window.history.replaceState(window.history.state, "", url);
      }
      let value = sessionStorage.getItem(key);
      if (!value) {
        value = crypto.randomUUID();
        sessionStorage.setItem(key, value);
      }
      if (input.current) input.current.value = value;
      if (warning.current) warning.current.hidden = true;
    } catch {
      // Fail closed if the browser cannot persist the key across retries.
      if (input.current) input.current.value = "";
      if (warning.current) warning.current.hidden = false;
    }
  }, [actorId, date, kind, scope]);
  return <><input ref={input} type="hidden" name="request_id" defaultValue="" /><p ref={warning} className="form-warning" hidden>Unable to prepare a safe submission. Enable browser storage and reload.</p></>;
}
