"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";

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
  header,
  brand,
  navigation,
  footer,
  children,
}: {
  header?: React.ReactNode;
  brand: React.ReactNode;
  navigation: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const collapsed = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [menuOpen, setMenuOpen] = useState(false);
  const shellRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const shell = shellRef.current;
    const sidebar = sidebarRef.current;
    if (!shell || !sidebar) return;
    const updateHeight = () => shell.style.setProperty("--dashboard-sidebar-height", `${sidebar.getBoundingClientRect().height}px`);
    const intro = shell.querySelector<HTMLElement>(".dashboard-intro");
    const updateIntroHeight = () => {
      if (intro) shell.style.setProperty("--dashboard-intro-height", `${intro.getBoundingClientRect().height}px`);
    };
    updateHeight();
    updateIntroHeight();
    const observer = new ResizeObserver(updateHeight);
    const introObserver = new ResizeObserver(updateIntroHeight);
    observer.observe(sidebar);
    if (intro) introObserver.observe(intro);
    window.addEventListener("resize", updateHeight);
    window.addEventListener("resize", updateIntroHeight);
    return () => {
      observer.disconnect();
      introObserver.disconnect();
      window.removeEventListener("resize", updateHeight);
      window.removeEventListener("resize", updateIntroHeight);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        requestAnimationFrame(() => menuButtonRef.current?.focus());
      }
      if (event.key !== "Tab" || !sidebarRef.current) return;
      const controls = Array.from(sidebarRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    const desktop = window.matchMedia("(min-width: 721px)");
    const onResize = () => { if (desktop.matches) setMenuOpen(false); };
    document.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", onResize);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", onResize);
    };
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    requestAnimationFrame(() => menuButtonRef.current?.focus());
  }

  function toggle() {
    window.localStorage.setItem(storageKey, String(!collapsed));
    window.dispatchEvent(new Event("cashier-sidebar-change"));
  }

  return (
    <main ref={shellRef} className={`dashboard-shell${collapsed ? " sidebar-collapsed" : ""}${menuOpen ? " mobile-menu-open" : ""}`}>
      {menuOpen && <div className="mobile-menu-backdrop" onClick={closeMenu} aria-hidden="true" />}
      <aside ref={sidebarRef} className="dashboard-sidebar" id="dashboard-sidebar" role={menuOpen ? "dialog" : undefined} aria-modal={menuOpen ? true : undefined} aria-label={menuOpen ? "Navigation menu" : undefined} onClick={(event) => {
        if (menuOpen && (event.target as HTMLElement).closest("a[href]")) closeMenu();
      }}>
        <div className="sidebar-brand-row">
          {brand}
          <button className="sidebar-toggle" type="button" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} aria-controls="dashboard-navigation">
            {collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
          </button>
          <button ref={closeButtonRef} className="mobile-menu-close" type="button" onClick={closeMenu} aria-label="Close navigation menu"><X size={21} /></button>
        </div>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="sidebar-nav" id="dashboard-navigation" aria-label="Dashboard navigation">{navigation}</nav>
        {footer}
      </aside>
      <div className="dashboard-main" inert={menuOpen}>
        <header className={header ? "dashboard-intro" : "mobile-dashboard-bar"}>
          <div className="mobile-dashboard-brand">
            <button ref={menuButtonRef} className="mobile-menu-button" type="button" onClick={() => setMenuOpen(true)} aria-label="Open navigation menu" aria-expanded={menuOpen} aria-controls="dashboard-sidebar"><Menu size={23} /></button>
            <span>Cashier Records</span>
          </div>
          {header}
        </header>
        {children}
      </div>
    </main>
  );
}
