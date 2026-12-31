"use client";

import { useState } from "react";
import type { NativeRouteProps } from "./registry";
import type { ContentSection } from "./Rich";
import { Rich, SectionBody } from "./Rich";
import { PageShell } from "@/components/site/SiteChrome";
import { uiStringsFor } from "@/lib/ui-strings";

export function ContactPage({ content, config }: NativeRouteProps) {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<string>("");
  const [pending, setPending] = useState(false);
  const ui = uiStringsFor(config.defaultLanguage || "en");
  const sections = ((content as unknown as { sections?: ContentSection[] }).sections || []) as ContentSection[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setStatus(ui.contactSending || "Sending…");
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, message }),
      });
      if (res.ok) {
        setStatus(ui.contactSent || "Thanks — your message was received.");
        setMessage("");
      } else {
        setStatus(ui.contactFailed || "Your message could not be sent. Please try again.");
      }
    } catch {
      setStatus(ui.contactFailed || "Your message could not be sent. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <PageShell config={config} currentPath="/contact/">
      <section className="page-hero">
        <div className="container">
          <h1 className="page-title">{content.h1}</h1>
          <p className="page-lead">
            <Rich text={content.heroText} />
          </p>
        </div>
      </section>

      <div className="container page-flow">
        <section className="ss-section" id="contact-form" aria-labelledby="contact-form-title">
          <h2 className="ss-section-title" id="contact-form-title">
            Send a message
          </h2>
          <form className="contact-form" data-shipsite-contact onSubmit={submit}>
            <label className="field" htmlFor="contact-email">
              <span className="field-label">Your email</span>
              <input
                id="contact-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="field" htmlFor="contact-message">
              <span className="field-label">Message</span>
              <textarea
                id="contact-message"
                name="message"
                rows={6}
                required
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            <button type="submit" className="btn btn-primary" aria-busy={pending}>
              {pending ? ui.contactSending || "Sending…" : ui.contactSend || "Send message"}
            </button>
            <p data-shipsite-status role="status" aria-live="polite" className="form-status">
              {status}
            </p>
          </form>
        </section>

        {sections.map((section) => (
          <section
            className="ss-section"
            key={section.id}
            id={section.id}
            aria-labelledby={`${section.id}-title`}
          >
            {section.title ? (
              <h2 className="ss-section-title" id={`${section.id}-title`}>
                {section.title}
              </h2>
            ) : null}
            <SectionBody section={section} />
          </section>
        ))}
      </div>
    </PageShell>
  );
}
