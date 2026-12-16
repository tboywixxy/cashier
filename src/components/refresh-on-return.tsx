"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const cacheLifetimeMs = 60_000;
const visitedRoutes = new Map<string, number>();
let activeRoute: string | null = null;

export function RefreshOnReturn({ route }: { route: string }) {
  const router = useRouter();

  useEffect(() => {
    // A refresh can remount this component; only a navigation counts as a return.
    if (activeRoute === route) return;
    activeRoute = route;
    const now = Date.now();
    const lastVisit = visitedRoutes.get(route);
    visitedRoutes.set(route, now);
    if (lastVisit === undefined || now - lastVisit >= cacheLifetimeMs) return;

    const timer = window.setTimeout(() => router.refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [route, router]);

  return null;
}
