import type { NativeRouteProps } from "./registry";
import type { ContentSection } from "./Rich";
import { Rich, SectionBody } from "./Rich";
import { PageShell } from "@/components/site/SiteChrome";
import { CombineTool } from "./CombineTool2";
import { uiStringsFor } from "@/lib/ui-strings";

export function HomePage({ content, config }: NativeRouteProps) {
  const sections = ((content as unknown as { sections?: ContentSection[] }).sections || []) as ContentSection[];
  const faq = (content.faq || []) as { question: string; answer: string }[];
  const ui = uiStringsFor(config.defaultLanguage || "en");

  return (
    <PageShell config={config} currentPath="/">
      <section className="hero-tool" id="tool">
        <div className="container">
          <h1 className="hero-title">{content.h1}</h1>
          <CombineTool ui={ui} />
        </div>
      </section>

      <div className="container page-flow">
        {sections.map((section) => {
          if (section.id === "tool") {
            const items = section.items || [];
            return (
              <section className="ss-section" key={section.id} id="how-to-use" aria-labelledby="how-to-use-title">
                <h2 className="ss-section-title" id="how-to-use-title">
                  {section.title || "How to combine two images"}
                </h2>
                <ol className="ss-points ss-steps">
                  {items.map((item, i) => (
                    <li key={i}>
                      {item.title ? <h3 className="ss-point-title">{item.title}</h3> : null}
                      {item.body ? (
                        <p className="ss-body">
                          <Rich text={item.body} />
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </section>
            );
          }
          if (section.id === "faq") {
            return (
              <section className="ss-section" key={section.id} id="faq" aria-labelledby="faq-title">
                <h2 className="ss-section-title" id="faq-title">
                  {section.title}
                </h2>
                {section.body ? <p className="ss-body">{section.body}</p> : null}
                <div className="ss-faq">
                  {faq.map((q, i) => (
                    <details key={i} className="ss-faq-item">
                      <summary>{q.question}</summary>
                      <p className="ss-body">
                        <Rich text={q.answer} />
                      </p>
                    </details>
                  ))}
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
              <SectionBody section={section} />
            </section>
          );
        })}

        <section className="ss-section ss-closing" id="back-to-tool" aria-labelledby="back-to-tool-title">
          <h2 className="ss-section-title" id="back-to-tool-title">
            Combine two images now
          </h2>
          <a className="btn btn-primary" href="#tool">
            Combine two images
          </a>
        </section>
      </div>
    </PageShell>
  );
}
