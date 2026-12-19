import DashboardScreen from "./screen";

export const dynamic = "force-dynamic";

export default function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    success?: string;
    date?: string;
    cashier?: string;
    q?: string;
    tab?: string;
    assignment?: string;
    step?: string;
  }>;
}) {
  return <DashboardScreen section="overview" searchParams={searchParams} />;
}
