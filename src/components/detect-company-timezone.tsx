"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { detectCompanyTimezone } from "@/app/actions";

export function DetectCompanyTimezone({ companyId }: { companyId: string }) {
  const router = useRouter();

  useEffect(() => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return;
    let active = true;
    detectCompanyTimezone(timezone).then(() => {
      if (active) router.refresh();
    }).catch((error) => console.error("Company timezone detection failed", error));
    return () => { active = false; };
  }, [companyId, router]);

  return null;
}
