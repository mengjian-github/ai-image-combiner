import type { NativeRouteProps } from "./registry";
import type { ContentSection } from "./Rich";
import { Rich, SectionBody } from "./Rich";
import { PageShell } from "@/components/site/SiteChrome";

export function CookiesPage({ content, config }: NativeRouteProps) {
  const sections = ((content as unknown as { sections?: ContentSection[] }).sections || []) as ContentSection[];
  return (
    <PageShell config={config} currentPath="/cookies/">
      <section className="page-hero">
        <div className="container">
          <h1 className="page-title">{content.h1}</h1>
          <p className="page-lead">
            <Rich text={content.heroText} />
          </p>
        </div>
      </section>
      <div className="container legal-flow">
        {sections.map((section) => (
          <section className="legal-block" key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
            <h2 className="legal-title" id={`${section.id}-title`}>
              {section.title}
            </h2>
            <SectionBody section={section} />
          </section>
        ))}
      </div>
    </PageShell>
  );
}
