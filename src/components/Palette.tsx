import { useEffect, useMemo, useRef, useState } from "react";
import { fuzzy } from "../lib/fuzzy";

export type PaletteItem = {
  key: string;
  label: string;
  sub?: string;
  kind?: string;
  file?: string;
  ext?: string;
};

type Props = {
  title: string;
  placeholder: string;
  items: PaletteItem[];
  /**
   * When set, the list is produced by the backend for the typed query instead
   * of filtering `items` locally. Used for go-to-symbol, where the full table is
   * far too large to ship to the UI up front.
   */
  remote?: (query: string) => Promise<PaletteItem[]>;
  onPick: (item: PaletteItem, query: string) => void;
  onClose: () => void;
};

export function Palette({ title, placeholder, items, remote, onPick, onClose }: Props) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [remoteItems, setRemoteItems] = useState<PaletteItem[] | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Remote mode: one debounced query per pause, ignoring answers that arrive
  // after the query moved on.
  useEffect(() => {
    if (!remote) return;
    let cancelled = false;
    const id = window.setTimeout(() => {
      void remote(q).then((next) => {
        if (!cancelled) setRemoteItems(next);
      });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [q, remote]);

  const source = remote ? remoteItems ?? items : items;

  const scored = useMemo(() => {
    if (remote) return source.slice(0, 200).map((item) => ({ item, ranges: [] as number[] }));
    // `Foo.cs:12` means "that file, line 12" — the position is not part of the
    // name to match against.
    const needle = q.replace(/:\d+(:\d+)?$/, "");
    if (!needle.trim()) return source.slice(0, 200).map((item) => ({ item, ranges: [] as number[] }));
    const res: { item: PaletteItem; ranges: number[]; score: number }[] = [];
    for (const item of source) {
      const byName = fuzzy(needle, item.label);
      const byPath = item.sub ? fuzzy(needle, item.sub) : null;
      const hit = byName ?? byPath;
      if (!hit) continue;
      res.push({ item, ranges: byName ? hit.ranges : [], score: hit.score + (byName ? 15 : 0) });
    }
    // Equal scores are common (the same name in several folders); prefer the
    // shorter, shallower path so duplicates order predictably.
    res.sort(
      (a, b) =>
        b.score - a.score ||
        (a.item.sub ?? a.item.label).length - (b.item.sub ?? b.item.label).length ||
        (a.item.sub ?? "").localeCompare(b.item.sub ?? ""),
    );
    return res.slice(0, 200);
  }, [q, source, remote]);

  useEffect(() => {
    setSel(0);
  }, [q]);

  useEffect(() => {
    const el = listRef.current?.children[sel] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const commit = (idx: number) => {
    const hit = scored[idx];
    if (hit) onPick(hit.item, q);
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={q}
          placeholder={`${title} — ${placeholder}`}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, scored.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              commit(sel);
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {scored.length === 0 && <div className="palette-empty">没有匹配项</div>}
          {scored.map(({ item }, idx) => (
            <div
              key={item.key}
              className={`palette-item ${idx === sel ? "sel" : ""}`}
              onMouseEnter={() => setSel(idx)}
              onClick={() => commit(idx)}
            >
              {item.kind && <span className={`kind-chip kind-${item.kind}`}>{item.kind}</span>}
              {!item.kind && item.ext && <span className={`ext-badge ${item.ext === "cs" ? "ext-cs" : "ext-other"}`}>{item.ext.toUpperCase().slice(0, 4)}</span>}
              <span>{item.label}</span>
              {item.sub && <span className="sub">{item.sub}</span>}
              {item.file && <span className="file">{item.file}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
