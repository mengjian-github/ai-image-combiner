import type { NativeRouteProps } from "./registry";
import type { PageSection } from "@/lib/content";
import type { ContentSection } from "./Rich";
import { Rich, SectionBody } from "./Rich";
import { PageShell } from "@/components/site/SiteChrome";
import { BulkTool } from "./BulkTool";

export function BulkBackgroundPage({ content, config }: NativeRouteProps) {
  const sections = ((content as unknown as { sections?: PageSection[] }).sections || []) as PageSection[];
  const faq = (content.faq || []) as { question: string; answer: string }[];

  return (
    <PageShell config={config} currentPath="/bulk-background-remover/">
      <section className="hero-tool" id="tool">
        <div className="container">
          <h1 className="hero-title">{content.h1}</h1>
          <p className="page-lead">
            <Rich text={content.heroText} />
          </p>
          <BulkTool />
        </div>
      </section>

      <div className="container page-flow">
        {sections.map((section) => {
          if (section.id === "run-it") {
            const items = section.items || [];
            return (
              <section className="ss-section" key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
                <h2 className="ss-section-title" id={`${section.id}-title`}>
                  {section.title}
                </h2>
                {section.body ? (
                  <p className="ss-prose">
                    <Rich text={section.body} />
                  </p>
                ) : null}
                <ol className="ss-points ss-steps">
                  {items.map((item, i) => (
                    <li key={i}>
                      {item.title ? <h3 className="ss-point-title">{item.title}</h3> : null}
                      {item.body ? (
                        <p className="ss-prose">
                          <Rich text={item.body} />
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
                <p className="ss-prose">
                  <a className="btn btn-primary" href="#tool">
                    Back to the batch tool
                  </a>
                </p>
              </section>
            );
          }
          if (section.id === "faq") {
            return (
              <section className="ss-section" key={section.id} id="faq" aria-labelledby="faq-title">
                <h2 className="ss-section-title" id="faq-title">
                  {section.title}
                </h2>
                {section.body ? (
                  <p className="ss-prose">
                    <Rich text={section.body} />
                  </p>
                ) : null}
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
            );
          }
          if (section.id === "worked-example") {
            const img = section.image;
            const steps = section.steps || [];
            return (
              <section className="ss-section" key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
                <h2 className="ss-section-title" id={`${section.id}-title`}>
                  {section.title}
                </h2>
                <div className="ss-split">
                  <div>
                    {section.body
                      ? section.body.split(/\n\n+/).map((para, i) => (
                          <p className="ss-prose" key={i}>
                            <Rich text={para} />
                          </p>
                        ))
                      : null}
                    {steps.length ? (
                      <ol className="ss-points ss-steps">
                        {steps.map((step, i) => (
                          <li key={i}>
                            {step.title ? <h3 className="ss-point-title">{step.title}</h3> : null}
                            {step.body ? (
                              <p className="ss-prose">
                                <Rich text={step.body} />
                              </p>
                            ) : null}
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                  {img ? (
                    <figure className="ss-figure">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={img.src}
                        alt={img.alt}
                        loading="lazy"
                        style={img.fit === "contain" ? { objectFit: "contain" } : undefined}
                      />
                      {img.caption ? <figcaption>{img.caption}</figcaption> : null}
                      {img.credit ? (
                        <p className="ss-credit">
                          {img.sourceUrl ? (
                            <a href={img.sourceUrl} rel="nofollow noopener" target="_blank">
                              {img.credit}
                            </a>
                          ) : (
                            img.credit
                          )}
                        </p>
                      ) : null}
                    </figure>
                  ) : null}
                </div>
              </section>
            );
          }
          return (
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
              <SectionBody section={section as ContentSection} />
            </section>
          );
        })}

        <section className="ss-section ss-closing" id="back-to-tool" aria-labelledby="back-to-tool-title">
          <h2 className="ss-section-title" id="back-to-tool-title">
            Run your batch now
          </h2>
          <a className="btn btn-primary" href="#tool">
            Try one photo, then apply it to the batch
          </a>
        </section>
      </div>
    </PageShell>
  );
}
