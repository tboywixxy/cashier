import Link from "next/link";

export type DashboardTab = {
  key: string;
  label: string;
  href: string;
  count?: number;
  separate?: boolean;
};

export function DashboardTabs({
  items,
  active,
  label = "Sections",
}: {
  items: DashboardTab[];
  active: string;
  label?: string;
}) {
  return (
    <nav className="span12 dashboard-tabs" aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          className={`dashboard-tab${item.separate ? " dashboard-tab-separated" : ""}${active === item.key ? " active" : ""}`}
          aria-current={active === item.key ? "page" : undefined}
        >
          {item.label}
          {item.count ? <span className="dashboard-tab-count">{item.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
