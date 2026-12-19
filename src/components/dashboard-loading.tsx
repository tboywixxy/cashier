export function DashboardLoading({ fullPage = false }: { fullPage?: boolean }) {
  return (
    <div className={`dashboard-loading${fullPage ? " dashboard-loading-full" : ""}`} role="status" aria-label="Loading dashboard">
      <span className="dashboard-loading-spinner" aria-hidden="true" />
    </div>
  );
}
