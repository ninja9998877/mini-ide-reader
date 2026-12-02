import { useMemo } from "react";
import type { FileNode } from "../lib/api";

export type FlatNode = { node: FileNode; depth: number };

type Props = {
  nodes: FileNode[];
  expanded: Set<string>;
  onToggle: (rel: string) => void;
  activeRel: string | null;
  filter: string;
  onOpen: (rel: string, line?: number) => void;
};

function matches(node: FileNode, q: string): boolean {
  if (!q) return true;
  const lower = q.toLowerCase();
  if (node.rel.toLowerCase().includes(lower)) return true;
  return node.children.some((c) => matches(c, q));
}

function flatFilter(nodes: FileNode[], q: string, depth = 0, out: FlatNode[] = []): FlatNode[] {
  for (const n of nodes) {
    if (!matches(n, q)) continue;
    out.push({ node: n, depth });
    if (n.is_dir) flatFilter(n.children, q, depth + 1, out);
  }
  return out;
}

function extBadge(ext: string) {
  if (ext === "cs") return "ext-cs";
  if (ext.startsWith("asm")) return "ext-asmdef";
  return "ext-other";
}

export function FileTree({ nodes, expanded, onToggle, activeRel, filter, onOpen }: Props) {
  const rows = useMemo<FlatNode[]>(() => {
    if (filter.trim()) return flatFilter(nodes, filter.trim());
    const out: FlatNode[] = [];
    const walk = (list: FileNode[], depth: number) => {
      for (const n of list) {
        out.push({ node: n, depth });
        if (n.is_dir && expanded.has(n.rel)) walk(n.children, depth + 1);
      }
    };
    walk(nodes, 0);
    return out;
  }, [nodes, expanded, filter]);

  return (
    <div className="tree">
      {rows.map(({ node, depth }) => {
        const open = expanded.has(node.rel) || !!filter.trim();
        const fileCount = node.is_dir ? countFiles(node) : 0;
        return (
          <div
            key={node.rel}
            className={`tree-row ${node.rel === activeRel ? "active" : ""}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => (node.is_dir ? onToggle(node.rel) : onOpen(node.rel))}
            title={node.rel}
          >
            {node.is_dir ? (
              <>
                <span className={`chev ${open ? "open" : ""}`}>▶</span>
                <span>{open ? "📂" : "📁"}</span>
                <span className="fname">{node.name}</span>
                <span className="dim">{fileCount}</span>
              </>
            ) : (
              <>
                <span style={{ width: 12 }} />
                <span className={`ext-badge ${extBadge(node.ext)}`}>{node.ext.slice(0, 4).toUpperCase()}</span>
                <span className="fname">{node.name}</span>
              </>
            )}
          </div>
        );
      })}
      {rows.length === 0 && <div className="hint-line">没有匹配的条目</div>}
    </div>
  );
}

function countFiles(node: FileNode): number {
  if (!node.is_dir) return 1;
  return node.children.reduce((sum, c) => sum + countFiles(c), 0);
}
