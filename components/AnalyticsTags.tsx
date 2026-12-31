"use client";

import { useEffect } from "react";
import { siteConfig } from "@/lib/site-config";

type AnalyticsTags = {
  ga4?: string;
  clarity?: string;
  gtm?: string;
  cloudflare?: string | { token?: string } | null;
  plausible?: { src?: string; domain?: string } | null;
};

type TagWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  clarity?: ((...args: unknown[]) => void) & { q?: unknown[] };
  __shipsiteAnalyticsLoaded?: boolean;
};

function addScript(src: string, key: string, opts: { async?: boolean; defer?: boolean; attributes?: Record<string, string> } = {}): void {
  if (document.querySelector(`script[data-shipsite-analytics="${key}"]`)) return;
  if (Array.from(document.scripts).some((existing) => existing.src === src)) return;
  const script = document.createElement("script");
  script.src = src;
  script.setAttribute("data-shipsite-analytics", key);
  if (opts.async) script.async = true;
  if (opts.defer) script.defer = true;
  if (opts.attributes) {
    for (const [name, value] of Object.entries(opts.attributes)) script.setAttribute(name, value);
  }
  document.head.appendChild(script);
}

export default function AnalyticsTags() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production") return;
    const w = window as TagWindow;
    if (w.__shipsiteAnalyticsLoaded) return;
    const tags = (siteConfig as unknown as { analyticsTags?: AnalyticsTags }).analyticsTags;
    if (!tags || typeof tags !== "object") return;
    w.__shipsiteAnalyticsLoaded = true;

    const ga4 = typeof tags.ga4 === "string" ? tags.ga4.trim() : "";
    const clarity = typeof tags.clarity === "string" ? tags.clarity.trim() : "";
    const gtm = typeof tags.gtm === "string" ? tags.gtm.trim() : "";
    const cloudflareToken = typeof tags.cloudflare === "string"
      ? tags.cloudflare.trim()
      : tags.cloudflare && typeof tags.cloudflare === "object" && typeof tags.cloudflare.token === "string"
        ? tags.cloudflare.token.trim()
        : "";

    if (ga4) {
      w.dataLayer = w.dataLayer || [];
      if (typeof w.gtag !== "function") {
        w.gtag = function () {
          w.dataLayer!.push(arguments);
        };
        w.gtag("js", new Date());
      }
      w.gtag?.("config", ga4);
      addScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4)}`, "ga4", { async: true });
    }

    if (clarity) {
      if (typeof w.clarity !== "function") {
        const clarityStub = function () {
          const q = (clarityStub as { q?: unknown[] }).q = (clarityStub as { q?: unknown[] }).q || [];
          q.push(arguments);
        };
        w.clarity = clarityStub as TagWindow["clarity"];
      }
      addScript(`https://www.clarity.ms/tag/${encodeURIComponent(clarity)}`, "clarity", { async: true });
    }

    if (gtm) {
      w.dataLayer = w.dataLayer || [];
      w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      addScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtm)}`, "gtm", { async: true });
    }

    if (cloudflareToken) {
      addScript("https://static.cloudflareinsights.com/beacon.min.js", "cloudflare", {
        defer: true,
        attributes: { "data-cf-beacon": JSON.stringify({ token: cloudflareToken }) },
      });
    }

    const plausible = tags.plausible;
    if (plausible && typeof plausible.src === "string" && plausible.src) {
      let valid = false;
      try {
        valid = new URL(plausible.src).protocol === "https:";
      } catch {
        valid = false;
      }
      if (valid) {
        const domain = typeof plausible.domain === "string" ? plausible.domain : "";
        addScript(plausible.src, "plausible", {
          defer: true,
          attributes: domain ? { "data-domain": domain } : undefined,
        });
      }
    }
  }, []);

  return null;
}
