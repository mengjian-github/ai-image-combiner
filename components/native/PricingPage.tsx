"use client";

import { useState } from "react";
import type { NativeRouteProps } from "./registry";
import type { ContentSection } from "./Rich";
import { Rich, SectionBody } from "./Rich";
import { PageShell } from "@/components/site/SiteChrome";

type PlanFeature = { lead: string; sub?: string };

const FREE_FEATURES: PlanFeature[] = [
  { lead: "30 composites a month" },
  { lead: "Built-in subject cutout and manual mask brush" },
  { lead: "Background replacement and drop shadow" },
  { lead: "Exports up to 1280 px as JPG, no watermark" },
];

// Each paid feature leads with what changes for the buyer; the counts and
// formats sit underneath in small print.
const PRO_FEATURES: PlanFeature[] = [
  {
    lead: "Cutouts clean enough to drop straight into a listing",
    sub: "Transparent PNG and JPG up to 4000 px on the long edge",
  },
  {
    lead: "Clear a whole product set in one pass, not one photo at a time",
    sub: "One background and shadow applied to up to 50 photos in a batch",
  },
  {
    lead: "Keep one consistent look across every photo",
    sub: "10 saved background and shadow presets",
  },
  {
    lead: "A month of listings without hitting the cap",
    sub: "300 composites a month",
  },
];

type Plan = {
  id: string;
  name: string;
  price: string;
  compare?: string;
  period: string;
  note: string;
  features: PlanFeature[];
  cta: string | null;
  product: string | null;
  href: string | null;
  featured?: boolean;
};

const PLANS: Record<"monthly" | "yearly", Plan[]> = {
  monthly: [
    {
      id: "free",
      name: "Free",
      price: "$0",
      period: "forever",
      note: "No account needed",
      features: FREE_FEATURES,
      cta: null,
      product: null,
      href: null,
    },
    {
      id: "pro",
      name: "Pro",
      price: "$4.99",
      period: "first month, then $9.99/month",
      note: "Cancel anytime",
      features: PRO_FEATURES,
      cta: "Get Pro monthly",
      product: "pro",
      href: "/api/pay/checkout?plan=pro",
      featured: true,
    },
  ],
  yearly: [
    {
      id: "free",
      name: "Free",
      price: "$0",
      period: "forever",
      note: "No account needed",
      features: FREE_FEATURES,
      cta: null,
      product: null,
      href: null,
    },
    {
      id: "pro-annual",
      name: "Pro",
      price: "$7.42",
      period: "per month, billed $89 yearly",
      note: "Save 26% against monthly",
      features: PRO_FEATURES,
      cta: "Get Pro yearly",
      product: "pro-annual",
      href: "/api/pay/checkout?plan=pro-annual",
      featured: true,
    },
  ],
};

export function PricingPage({ content, config }: NativeRouteProps) {
  const [period, setPeriod] = useState<"monthly" | "yearly">("monthly");
  const sections = ((content as unknown as { sections?: ContentSection[] }).sections || []) as ContentSection[];
  const faq = (content.faq || []) as { question: string; answer: string }[];

  return (
    <PageShell config={config} currentPath="/pricing/">
      <section className="page-hero">
        <div className="container">
          <h1 className="page-title">{content.h1}</h1>
          <p className="page-lead">
            <Rich text={content.heroText} />
          </p>
        </div>
      </section>

      <div className="container page-flow">
        <section className="ss-section" id="plans" aria-labelledby="plans-title">
          <div className="pricing-head">
            <h2 className="ss-section-title" id="plans-title">
              Plans
            </h2>
            <div className="period-toggle" role="group" aria-label="Billing period">
              <button
                type="button"
                className="period-btn"
                aria-pressed={period === "monthly"}
                onClick={() => setPeriod("monthly")}
              >
                Monthly
              </button>
              <button
                type="button"
                className="period-btn"
                aria-pressed={period === "yearly"}
                onClick={() => setPeriod("yearly")}
              >
                Yearly
              </button>
            </div>
          </div>

          {(["monthly", "yearly"] as const).map((p) => (
            <div key={p} className="plan-grid" data-period={p} hidden={period !== p}>
              {PLANS[p].map((plan) => (
                <article
                  key={plan.id}
                  className={`plan-card${plan.featured ? " is-featured" : ""}`}
                >
                  {plan.featured ? <p className="plan-badge">Most popular</p> : null}
                  <h3 className="plan-name">{plan.name}</h3>
                  {plan.compare ? (
                    <p className="plan-price-row">
                      <span className="plan-price">{plan.price}</span>
                      <s className="plan-compare" aria-label={`Regular price ${plan.compare}`}>
                        {plan.compare}
                      </s>
                    </p>
                  ) : (
                    <p className="plan-price">{plan.price}</p>
                  )}
                  <p className="plan-period">{plan.period}</p>
                  {plan.note ? <p className="plan-note">{plan.note}</p> : null}
                  <ul className="plan-features">
                    {plan.features.map((f, i) => (
                      <li key={i}>
                        <span className="plan-feature-lead">{f.lead}</span>
                        {f.sub ? <span className="plan-feature-sub">{f.sub}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {plan.cta && plan.href && plan.product ? (
                    <a
                      className="btn btn-primary"
                      href={plan.href}
                      data-shipsite-checkout
                      data-product={plan.product}
                      data-shipsite-cta
                      data-shipsite-moment="page"
                      data-shipsite-offer={plan.product}
                    >
                      {plan.cta}
                    </a>
                  ) : (
                    <a className="btn btn-secondary" href="/#tool">
                      Combine two images free
                    </a>
                  )}
                </article>
              ))}
            </div>
          ))}
        </section>

        {sections
          .filter((s) => s.id !== "plans" && s.id !== "faq")
          .map((section) => (
            <section
              className="ss-section"
              key={section.id}
              id={section.id}
              aria-labelledby={`${section.id}-title`}
            >
              <h2 className="ss-section-title" id={`${section.id}-title`}>
                {section.title}
              </h2>
              <SectionBody section={section} />
            </section>
          ))}

        <section className="ss-section" id="faq" aria-labelledby="faq-title">
          <h2 className="ss-section-title" id="faq-title">
            Billing questions
          </h2>
          <div className="ss-faq">
            {faq.map((q, i) => (
              <details key={i} className="ss-faq-item">
                <summary>{q.question}</summary>
                <p className="ss-prose">
                  <Rich text={q.answer} />
                </p>
              </details>
            ))}
          </div>
        </section>
      </div>
    </PageShell>
  );
}
