import { notFound } from "next/navigation";
import DashboardScreen, { type AdminSection } from "../screen";

export const dynamic = "force-dynamic";

const sections: AdminSection[] = ["cashiers", "reconciliation", "shifts", "operations", "team", "settings", "activity", "profile", "history", "telecel", "customer-care"];

export default async function DashboardSection({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{
    error?: string;
    success?: string;
    date?: string;
    cashier?: string;
    q?: string;
    page?: string;
    tab?: string;
    direction?: string;
    record?: string;
    shift?: string;
    device?: string;
  }>;
}) {
  const { section } = await params;
  if (!sections.includes(section as AdminSection)) notFound();
  return (
    <DashboardScreen
      section={section as AdminSection}
      searchParams={searchParams}
    />
  );
}
