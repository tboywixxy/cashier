"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

const storageKey = "cashier-sidebar-collapsed";
function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener("cashier-sidebar-change", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("cashier-sidebar-change", callback);
  };
}
const getSnapshot = () => window.localStorage.getItem(storageKey) === "true";
const getServerSnapshot = () => false;

export function DashboardShell({
  brand,
  navigation,
  footer,
  children,
}: {
  brand: React.ReactNode;
  navigation: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const collapsed = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const shellRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const shell = shellRef.current;
    const sidebar = sidebarRef.current;
    if (!shell || !sidebar) return;
    const updateHeight = () => shell.style.setProperty("--dashboard-sidebar-height", `${sidebar.getBoundingClientRect().height}px`);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(sidebar);
    window.addEventListener("resize", updateHeight);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeight);
    };
  }, []);

  function toggle() {
    window.localStorage.setItem(storageKey, String(!collapsed));
    window.dispatchEvent(new Event("cashier-sidebar-change"));
  }

  return (
    <main ref={shellRef} className={`dashboard-shell${collapsed ? " sidebar-collapsed" : ""}`}>
      <aside ref={sidebarRef} className="dashboard-sidebar" id="dashboard-sidebar">
        <div className="sidebar-brand-row">
          {brand}
          <button className="sidebar-toggle" type="button" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} aria-controls="dashboard-navigation">
            {collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
          </button>
        </div>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="sidebar-nav" id="dashboard-navigation" aria-label="Dashboard navigation">{navigation}</nav>
        {footer}
      </aside>
      <div className="dashboard-main">{children}</div>
    </main>
  );
}
