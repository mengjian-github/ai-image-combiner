"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { SiteConfig } from "@/lib/site-config";
import { AccountArea } from "@/components/AccountArea";
import { SiteEvents } from "@/components/SiteEvents";

type ChromeProps = {
  config: SiteConfig;
  currentPath?: string;
};

function normPath(p: string): string {
  const trimmed = (p || "/").trim();
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const withoutTrailing = withLeading.replace(/\/+$/, "");
  return withoutTrailing || "/";
}

function isActive(href: string, currentPath?: string): boolean {
  if (!currentPath) return false;
  return normPath(href) === normPath(currentPath);
}

export function SiteHeader({ config, currentPath }: ChromeProps) {
  const pathname = usePathname();
  const activePath = currentPath || pathname || "/";
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const brandLogo = config.brandLogo;
  const nav = config.nav || [];

  return (
    <header className="ss-header site-header">
      <div className="site-header-inner">
        <a className="site-brand" href="/" aria-label={config.brandName}>
          {brandLogo ? (
            <img className="site-brand-logo" src={brandLogo} alt="" width={36} height={36} />
          ) : null}
          <span className="site-brand-name">{config.brandName}</span>
        </a>

        <nav className="site-nav" aria-label="Main navigation">
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="site-nav-link"
              aria-current={isActive(item.href, currentPath) ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="site-header-end">
          <div className="site-account">
            <AccountArea />
          </div>
          <button
            type="button"
            className="site-menu-btn ss-secondary"
            aria-expanded={open}
            aria-controls="site-drawer"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>

      {open ? (
        <div id="site-drawer" className="site-drawer">
          <nav className="site-drawer-nav" aria-label="Mobile navigation">
            {nav.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="site-drawer-link"
                aria-current={isActive(item.href, activePath) ? "page" : undefined}
                onClick={() => setOpen(false)}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="site-drawer-account">
            <AccountArea layout="list" />
          </div>
        </div>
      ) : null}
    </header>
  );
}

export function SiteFooter({ config, currentPath }: ChromeProps) {
  const groups = config.footerGroups || [];
  const nav = config.nav || [];

  return (
    <footer className="ss-footer site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <a className="site-footer-logo" href="/">
            {config.brandLogo ? (
              <img src={config.brandLogo} alt="" width={36} height={36} />
            ) : null}
            <span>{config.brandName}</span>
          </a>
          {config.footerNote ? <p className="site-footer-note">{config.footerNote}</p> : null}
        </div>

        <div className="site-footer-groups">
          {groups.map((group) => (
            <div key={group.title} className="site-footer-group">
              <h2 className="site-footer-title">{group.title}</h2>
              <ul>
                {group.links.map((link) => (
                  <li key={link.href + link.label}>
                    <a
                      href={link.href}
                      aria-current={isActive(link.href, currentPath) ? "page" : undefined}
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="site-footer-group">
            <h2 className="site-footer-title">This site</h2>
            <ul>
              {nav.map((item) => (
                <li key={item.href + item.label}>
                  <a href={item.href}>{item.label}</a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </footer>
  );
}

export function PageShell({
  config,
  currentPath,
  children,
}: ChromeProps & { children: ReactNode }) {
  return (
    <>
      <a className="ss-skip" href="#main">
        Skip to main content
      </a>
      <SiteHeader config={config} currentPath={currentPath} />
      <main id="main">{children}</main>
      <SiteFooter config={config} currentPath={currentPath} />
      <SiteEvents />
    </>
  );
}
