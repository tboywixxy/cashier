"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const routeOf = (url: URL) => `${url.pathname}${url.search}`;
const navButtonSelector =
  "a.btn, a.dashboard-tab, a.sidebar-link, .simple-shift-switcher a, .cashier-shift-switcher a, .cashier-step-tabs a";

export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const route = `${pathname}${searchParams.size ? `?${searchParams}` : ""}`;
  const barRef = useRef<HTMLDivElement>(null);
  const currentRouteRef = useRef(route);
  const activeRef = useRef(false);
  const progressRef = useRef(0);
  const advanceRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hideRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLinkRef = useRef<HTMLAnchorElement | null>(null);

  const clearPendingLink = useCallback(() => {
    const link = pendingLinkRef.current;
    if (!link) return;
    delete link.dataset.submitting;
    link.removeAttribute("aria-busy");
    pendingLinkRef.current = null;
  }, []);

  const finish = useCallback(() => {
    clearPendingLink();
    if (!activeRef.current) return;
    activeRef.current = false;
    if (advanceRef.current) clearInterval(advanceRef.current);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    const bar = barRef.current;
    if (!bar) return;
    bar.style.transform = "scaleX(1)";
    hideRef.current = setTimeout(() => {
      bar.style.opacity = "0";
    }, 240);
  }, [clearPendingLink]);

  const start = useCallback(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (advanceRef.current) clearInterval(advanceRef.current);
    if (hideRef.current) clearTimeout(hideRef.current);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    activeRef.current = true;
    progressRef.current = 0.08;
    bar.style.transition = "none";
    bar.style.transform = "scaleX(0)";
    void bar.offsetWidth;
    bar.style.transition = "";
    bar.style.opacity = "1";
    bar.style.transform = "scaleX(0.08)";
    advanceRef.current = setInterval(() => {
      progressRef.current = Math.min(0.92, progressRef.current + (0.92 - progressRef.current) * 0.13);
      bar.style.transform = `scaleX(${progressRef.current})`;
    }, 180);
    // An interrupted or failed navigation must not leave the line on screen.
    timeoutRef.current = setTimeout(finish, 30_000);
  }, [finish]);

  useEffect(() => {
    if (currentRouteRef.current !== route) {
      currentRouteRef.current = route;
      finish();
    }
  }, [route, finish]);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const link = target.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.hasAttribute("download") || (link.getAttribute("target") && link.getAttribute("target") !== "_self")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin === window.location.origin && routeOf(url) !== currentRouteRef.current) {
        if (link.matches(navButtonSelector)) {
          clearPendingLink();
          link.dataset.submitting = "true";
          link.setAttribute("aria-busy", "true");
          pendingLinkRef.current = link;
        }
        start();
      }
    }

    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "get") return;
      if (form.target && form.target !== "_self") return;
      const url = new URL(form.action, window.location.href);
      if (url.origin !== window.location.origin) return;
      const data = new FormData(form, event.submitter ?? undefined);
      const query = new URLSearchParams();
      data.forEach((value, key) => {
        if (typeof value === "string") query.append(key, value);
      });
      url.search = query.toString();
      if (routeOf(url) !== currentRouteRef.current) start();
    }

    function onPopState() {
      if (routeOf(new URL(window.location.href)) !== currentRouteRef.current) start();
    }

    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", finish);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pageshow", finish);
      clearPendingLink();
      if (advanceRef.current) clearInterval(advanceRef.current);
      if (hideRef.current) clearTimeout(hideRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [start, finish, clearPendingLink]);

  return <div ref={barRef} className="navigation-progress" aria-hidden="true" />;
}
