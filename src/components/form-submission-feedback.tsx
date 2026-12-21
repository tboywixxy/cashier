"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

type Status = { message: string; stalled: boolean } | null;

export function FormSubmissionFeedback() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const route = `${pathname}?${searchParams}`;
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    const pending = new Map<HTMLFormElement, { buttons: { element: HTMLButtonElement | HTMLInputElement; previousAriaDisabled: string | null }[]; timer: number }>();
    let validationTimer: number | undefined;
    let reportingInvalid = false;

    function clearPending() {
      for (const [form, entry] of pending) {
        window.clearTimeout(entry.timer);
        form.removeAttribute("aria-busy");
        for (const { element, previousAriaDisabled } of entry.buttons) {
          if (previousAriaDisabled === null) element.removeAttribute("aria-disabled");
          else element.setAttribute("aria-disabled", previousAriaDisabled);
          delete element.dataset.submitting;
        }
      }
      pending.clear();
      setStatus(null);
    }

    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.hasAttribute("data-managed-submit")) return;
      if (pending.has(form)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (form.hasAttribute("data-confirm-form") && form.dataset.confirmed !== "true") return;
      if (validationTimer) window.clearTimeout(validationTimer);

      const actionAttr = form.getAttribute("action") ?? "";
      const isServerAction = actionAttr.startsWith("javascript:") || form.enctype === "multipart/form-data";
      const isGetNavigation = form.method.toLowerCase() === "get" && !isServerAction;

      const buttons = Array.from(form.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not([type='button']):not([type='reset']), input[type='submit']"));
      const buttonStates = buttons.map((element) => ({ element, previousAriaDisabled: element.getAttribute("aria-disabled") }));
      const submitter = event.submitter;
      const activeButton = submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : buttons[0];
      if (activeButton && !buttons.includes(activeButton)) {
        buttons.push(activeButton);
        buttonStates.push({ element: activeButton, previousAriaDisabled: activeButton.getAttribute("aria-disabled") });
      }
      const label = activeButton?.textContent?.trim() || activeButton?.getAttribute("aria-label") || "request";
      const timer = window.setTimeout(() => {
        if (isGetNavigation) {
          clearPending();
        } else {
          setStatus({ message: "Saving is taking longer than usual. Please wait for the result.", stalled: false });
        }
      }, isGetNavigation ? 15_000 : 45_000);
      pending.set(form, { buttons: buttonStates, timer });
      form.setAttribute("aria-busy", "true");
      for (const button of buttons) button.setAttribute("aria-disabled", "true");
      if (activeButton && !activeButton.hasAttribute("data-submit-button")) {
        activeButton.dataset.submitting = "true";
      }
      if (!isGetNavigation) {
        setStatus({ message: `${label} in progress…`, stalled: false });
      }
    }

    function onInvalid(event: Event) {
      if (reportingInvalid) return;
      const field = event.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) return;
      reportingInvalid = true;
      queueMicrotask(() => { reportingInvalid = false; });
      const label = field.labels?.[0]?.textContent?.trim() || field.getAttribute("aria-label") || "This field";
      setStatus({ message: `${label}: ${field.validationMessage}`, stalled: true });
      if (validationTimer) window.clearTimeout(validationTimer);
      validationTimer = window.setTimeout(() => setStatus(null), 7000);
    }

    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("invalid", onInvalid, true);
    window.addEventListener("pageshow", clearPending);
    return () => {
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("invalid", onInvalid, true);
      window.removeEventListener("pageshow", clearPending);
      if (validationTimer) window.clearTimeout(validationTimer);
      clearPending();
    };
  }, [route]);

  return status && <div className={`app-toast app-toast-pending${status.stalled ? " app-toast-stalled" : ""}`} role={status.stalled ? "alert" : "status"} aria-live={status.stalled ? "assertive" : "polite"}>
    {!status.stalled && <span className="button-spinner" aria-hidden="true" />}
    <span>{status.message}</span>
  </div>;
}
