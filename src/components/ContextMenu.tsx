import { useEffect, useRef } from "react";

export type MenuItem = {
  label: string;
  /** Rendered right-aligned, e.g. "Shift+F12". */
  hint?: string;
  disabled?: boolean;
  onSelect: () => void;
};

type Props = {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
};

/**
 * The only mouse-reachable path to definition/reference actions.
 *
 * Shortcuts alone are undiscoverable: nothing on screen tells a reader that
 * Shift+F12 exists. A right-click menu is what VS / VS Code / Cursor users
 * reach for first, so the same actions live there too.
 */
export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    // Capture phase: a click anywhere else dismisses before it lands.
    window.addEventListener("mousedown", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey, true);
    const onScroll = () => onClose();
    window.addEventListener("wheel", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", onScroll, true);
    };
  }, [onClose]);

  // Keep the menu inside the window even when the click is near an edge.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth) el.style.left = `${Math.max(4, x - r.width)}px`;
    if (r.bottom > window.innerHeight) el.style.top = `${Math.max(4, y - r.height)}px`;
  }, [x, y]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      style={{ left: x, top: y }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) => (
        <button
          key={`${item.label}-${i}`}
          className="ctx-item"
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          <span>{item.label}</span>
          {item.hint && <span className="ctx-hint">{item.hint}</span>}
        </button>
      ))}
    </div>
  );
}
