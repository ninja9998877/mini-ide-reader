import type { SymbolDto } from "../lib/api";

type Props = {
  symbols: SymbolDto[];
  onPick: (s: SymbolDto) => void;
};

const INDENT_KINDS = new Set(["namespace", "class", "struct", "interface", "enum", "record"]);

/** Nested outline: types and namespaces indent their members. */
export function Outline({ symbols, onPick }: Props) {
  const byId = new Map<number, SymbolDto>();
  for (const s of symbols) byId.set(s.id, s);

  const depthOf = (s: SymbolDto): number => {
    let depth = 0;
    let cur = s.parent != null ? byId.get(s.parent) : undefined;
    let guard = 0;
    while (cur && guard++ < 20) {
      depth += 1;
      cur = cur.parent != null ? byId.get(cur.parent) : undefined;
    }
    return depth;
  };

  return (
    <div className="tree">
      {symbols.map((s) => {
        const depth = depthOf(s);
        const display = INDENT_KINDS.has(s.kind) ? s.name : `${s.name}${s.return_type ? "" : ""}`;
        return (
          <div
            key={s.id}
            className="outline-row"
            style={{ paddingLeft: 8 + depth * 12 }}
            title={`${s.signature}\n${s.file_rel}:${s.line}`}
            onClick={() => onPick(s)}
          >
            <span className={`kind-chip kind-${s.kind}`}>{s.kind.slice(0, 3).toUpperCase()}</span>
            <span className="nm">{display}</span>
            {!INDENT_KINDS.has(s.kind) && s.signature && (
              <span className="sig">
                {s.signature.replace(/^.*?\b(\w+)\s*\(/, "$1(").slice(0, 40)}
              </span>
            )}
            <span className="dim" style={{ marginLeft: "auto", color: "var(--text-faint)", fontSize: 10 }}>
              {s.line}
            </span>
          </div>
        );
      })}
    </div>
  );
}
