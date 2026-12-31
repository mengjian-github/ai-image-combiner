import type { ReactNode } from "react";

const LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;

/** Render approved copy that may contain markdown links as real anchors. */
export function Rich({ text }: { text?: string | null }): ReactNode {
  const value = text || "";
  if (!value) return null;
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  LINK_RE.lastIndex = 0;
  let key = 0;
  while ((m = LINK_RE.exec(value))) {
    if (m.index > last) out.push(value.slice(last, m.index));
    out.push(
      <a key={`lnk-${key++}`} href={m[2]}>
        {m[1]}
      </a>,
    );
    last = m.index + m[0].length;
  }
  if (last < value.length) out.push(value.slice(last));
  return <>{out}</>;
}

export type ContentItem = { title?: string; body?: string };
export type ContentTable = {
  caption?: string;
  columns?: string[];
  rows?: { cells: string[] }[];
};
export type ContentSection = {
  id: string;
  title?: string;
  body?: string;
  items?: ContentItem[];
  table?: ContentTable;
};

export function SectionBody({ section }: { section: ContentSection }) {
  const items = section.items || [];
  const table = section.table;
  return (
    <>
      {section.body ? (
        <p className="ss-prose">
          <Rich text={section.body} />
        </p>
      ) : null}
      {table && table.columns && table.columns.length ? (
        <div className="ss-scroll">
          <table className="ss-table">
            {table.caption ? <caption>{table.caption}</caption> : null}
            <thead>
              <tr>
                {table.columns.map((c, i) => (
                  <th key={i} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(table.rows || []).map((row, ri) => (
                <tr key={ri}>
                  {row.cells.map((cell, ci) => (
                    <td key={ci}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {items.length ? (
        <ul className="ss-points">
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
        </ul>
      ) : null}
    </>
  );
}
