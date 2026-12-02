import { useMemo, useState } from "react";
import type { HitLine, SearchResult } from "../lib/api";

type Props = {
  result: SearchResult;
  query: string;
  onOpen: (rel: string, hit: HitLine) => void;
};

/** Highlight the matched text inside a snippet, safely (no HTML injection). */
function Snippet({ text, query }: { text: string; query: string }) {
  const parts = useMemo(() => {
    if (!query) return [{ text, hit: false }];
    const lower = text.toLowerCase();
    const needle = query.toLowerCase();
    const out: { text: string; hit: boolean }[] = [];
    let i = 0;
    while (i < text.length) {
      const found = lower.indexOf(needle, i);
      if (found < 0) {
        out.push({ text: text.slice(i), hit: false });
        break;
      }
      if (found > i) out.push({ text: text.slice(i, found), hit: false });
      out.push({ text: text.slice(found, found + needle.length), hit: true });
      i = found + needle.length;
    }
    return out;
  }, [text, query]);

  return (
    <>
      {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

export function ResultsList({ result, query, onOpen }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  return (
    <div>
      {result.files.map((file) => {
        const isCollapsed = collapsed.has(file.rel);
        return (
          <div key={file.rel}>
            <div
              className="result-file"
              title={file.rel}
              onClick={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  if (next.has(file.rel)) next.delete(file.rel);
                  else next.add(file.rel);
                  return next;
                })
              }
            >
              <span className="chev" style={{ color: "var(--text-faint)", fontSize: 9 }}>
                {isCollapsed ? "▶" : "▼"}
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {file.rel.split("/").pop()}
              </span>
              <span className="count">{file.hits.length}</span>
            </div>
            {!isCollapsed &&
              file.hits.map((hit, i) => (
                <div
                  key={`${hit.line}:${hit.col}:${i}`}
                  className="result-hit"
                  onClick={() => onOpen(file.rel, hit)}
                  title={`${file.rel}:${hit.line}`}
                >
                  <span className="ln">{hit.line}</span>
                  <span className="snippet">
                    <Snippet text={hit.text} query={query} />
                  </span>
                  {hit.container && <span className="where">{hit.container}</span>}
                  {hit.is_decl && <span className="where" style={{ color: "#7fbf7f" }}>声明</span>}
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}
