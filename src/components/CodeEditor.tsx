import { useEffect, useMemo, useRef } from "react";
import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  highlightSpecialChars,
  gutter,
  GutterMarker,
} from "@codemirror/view";
import {
  StreamLanguage,
  bracketMatching,
  syntaxHighlighting,
  HighlightStyle,
} from "@codemirror/language";
import { search, searchKeymap, openSearchPanel, highlightSelectionMatches } from "@codemirror/search";
import { csharp } from "@codemirror/legacy-modes/mode/clike";
import { history, defaultKeymap } from "@codemirror/commands";
import { tags as t } from "@lezer/highlight";

export type EditorBridge = {
  goto(line: number, col?: number): void;
  openSearch(): void;
  cursor(): { line: number; col: number };
  wordAtCursor(): string;
};

type Props = {
  rel: string;
  text: string;
  /** Bump `nonce` to move the caret even when the target is unchanged. */
  target: { line: number; col: number; nonce: number } | null;
  onCursorMove: (line: number, col: number) => void;
  onGotoDefinition: (line: number, col: number) => void;
  onBridge: (bridge: EditorBridge | null) => void;
  onEscape: () => void;
  /** Right-click: a menu is the only discoverable way to reach the actions. */
  onContextMenu: (x: number, y: number) => void;
};

const jumpHighlight = Decoration.line({ class: "cm-jump-line" });

const setJumpLine = StateEffect.define<number | null>();
const jumpField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setJumpLine)) {
        deco = e.value == null ? Decoration.none : Decoration.set([jumpHighlight.range(tr.state.doc.line(e.value).from)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const symbolGutter = gutter({
  class: "cm-symbol-gutter",
  lineMarker(view, line) {
    const text = view.state.doc.lineAt(line.from).text.trim();
    if (/^(public|private|protected|internal|static|abstract|sealed|partial|\[)/.test(text)) {
      return new (class extends GutterMarker {
        toDOM() {
          const el = document.createElement("span");
          el.className = "cm-symbol-dot";
          el.textContent = "●";
          return el;
        }
      })();
    }
    return null;
  },
});

const theme = EditorView.theme(
  {
    "&": { color: "#d4d4d4", backgroundColor: "#1e1e1e", height: "100%", fontSize: "var(--editor-font-size, 13px)" },
    ".cm-content": {
      fontFamily: "var(--editor-font, 'Cascadia Code', Consolas, 'JetBrains Mono', monospace)",
      caretColor: "#e6e6e6",
      padding: "8px 0",
    },
    // A read-only editor still needs an obvious caret when focused.
    "&.cm-focused .cm-cursor, .cm-cursor": { borderLeftWidth: "2px", borderLeftColor: "#e6e6e6" },
    ".cm-cursorLayer": { pointerEvents: "none" },
    "&.cm-focused .cm-selectionBackground": { backgroundColor: "#264f78" },
    ".cm-scroller": { lineHeight: "1.55", overflow: "auto" },
    "&.cm-focused .cm-cursor": { borderLeftColor: "#aeafad" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "#264f78",
    },
    ".cm-gutters": {
      backgroundColor: "#1e1e1e",
      color: "#858585",
      border: "none",
      paddingRight: "4px",
    },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#c6c6c6" },
    ".cm-activeLine": { backgroundColor: "#ffffff08" },
    ".cm-jump-line": { backgroundColor: "#ffd7001a" },
    ".cm-symbol-dot": { color: "#4ec9b0", fontSize: "9px", opacity: "0.75" },
    ".cm-selectionMatch": { backgroundColor: "#3a3d41" },
    ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
      backgroundColor: "#3a3d41",
      outline: "1px solid #888",
    },
    ".cm-searchMatch": { backgroundColor: "#623315" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "#9e6a03" },
    ".cm-panels": { backgroundColor: "#252526", color: "#ccc" },
    ".cm-panels input": {
      backgroundColor: "#3c3c3c",
      color: "#e6e6e6",
      border: "1px solid #464646",
      borderRadius: "2px",
      padding: "2px 4px",
      fontSize: "12px",
    },
    ".cm-panels button": {
      backgroundColor: "#3c3c3c",
      color: "#e6e6e6",
      border: "1px solid #464646",
      borderRadius: "2px",
      padding: "2px 6px",
      fontSize: "12px",
      cursor: "pointer",
    },
    ".cm-button": { backgroundImage: "none" },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: "#569cd6" },
  { tag: [t.typeName, t.className, t.namespace], color: "#4ec9b0" },
  { tag: [t.string, t.special(t.string)], color: "#ce9178" },
  { tag: t.comment, color: "#6a9955", fontStyle: "italic" },
  { tag: [t.number, t.bool, t.null], color: "#b5cea8" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#dcdcaa" },
  { tag: [t.propertyName], color: "#9cdcfe" },
  { tag: [t.variableName], color: "#9cdcfe" },
  { tag: [t.operator, t.punctuation], color: "#d4d4d4" },
  { tag: t.invalid, color: "#f44747" },
  { tag: t.meta, color: "#c586c0" },
  { tag: t.tagName, color: "#4ec9b0" },
]);

export function CodeEditor({
  rel,
  text,
  target,
  onCursorMove,
  onGotoDefinition,
  onBridge,
  onEscape,
  onContextMenu,
}: Props) {
  const host = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacks = useRef({ onCursorMove, onGotoDefinition, onEscape, onBridge, onContextMenu });
  callbacks.current = { onCursorMove, onGotoDefinition, onEscape, onBridge, onContextMenu };

  const language = useMemo(() => {
    if (rel.endsWith(".cs")) return StreamLanguage.define(csharp);
    return [];
  }, [rel]);

  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      lineNumbers(),
      symbolGutter,
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      drawSelection(),
      history(),
      bracketMatching(),
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([...searchKeymap, ...defaultKeymap]),
      syntaxHighlighting(highlight),
      jumpField,
      theme,
      // Read-only, but still a real caret: `readOnly` rejects every document
      // change while leaving focus, selection and keyboard navigation native.
      // `editable(false)` would make the content DOM unfocusable, which is why
      // arrow keys did nothing after opening a file.
      EditorState.readOnly.of(true),
      EditorView.contentAttributes.of({
        "data-language": rel.split(".").pop() || "",
        tabindex: "0",
        spellcheck: "false",
        autocapitalize: "off",
      }),
      language,
      EditorView.updateListener.of((u) => {
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          callbacks.current.onCursorMove(line.number, head - line.from + 1);
        }
      }),
      EditorView.domEventHandlers({
        mousedown(e, view) {
          if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
            const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos != null) {
              const line = view.state.doc.lineAt(pos);
              e.preventDefault();
              callbacks.current.onGotoDefinition(line.number, pos - line.from + 1);
            }
            return true;
          }
          return false;
        },
        keydown(e) {
          if (e.key === "Escape") {
            callbacks.current.onEscape();
            return false;
          }
          return false;
        },
        contextmenu(e, view) {
          e.preventDefault();
          // Land the caret on what was right-clicked, so the menu acts on that
          // word rather than wherever the caret happened to be.
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos != null) {
            view.dispatch({ selection: { anchor: pos } });
          }
          callbacks.current.onContextMenu(e.clientX, e.clientY);
          return true;
        },
      }),
    ];

    const view = new EditorView({
      state: EditorState.create({ doc: text, extensions }),
      parent: host.current,
    });
    viewRef.current = view;

    const bridge: EditorBridge = {
      goto(line, col) {
        const doc = view.state.doc;
        const ln = Math.min(Math.max(1, line), doc.lines);
        const info = doc.line(ln);
        const target = Math.min(info.from + Math.max(0, (col ?? 1) - 1), info.to);
        view.dispatch({
          selection: { anchor: target },
          effects: [EditorView.scrollIntoView(target, { y: "center" }), setJumpLine.of(ln)],
        });
        view.focus();
        window.setTimeout(() => {
          if (viewRef.current === view) view.dispatch({ effects: setJumpLine.of(null) });
        }, 1200);
      },
      openSearch() {
        view.focus();
        openSearchPanel(view);
      },
      cursor() {
        const head = view.state.selection.main.head;
        const line = view.state.doc.lineAt(head);
        return { line: line.number, col: head - line.from + 1 };
      },
      wordAtCursor() {
        const head = view.state.selection.main.head;
        return view.state.wordAt(head) ? view.state.sliceDoc(view.state.wordAt(head)!.from, view.state.wordAt(head)!.to) : "";
      },
    };
    callbacks.current.onBridge(bridge);

    return () => {
      callbacks.current.onBridge(null);
      view.destroy();
      viewRef.current = null;
    };
    // The view is rebuilt only when the document identity changes.
  }, [rel, text, language]);

  useEffect(() => {
    if (!target || !viewRef.current) return;
    const view = viewRef.current;
    const doc = view.state.doc;
    const ln = Math.min(Math.max(1, target.line), doc.lines);
    const info = doc.line(ln);
    const pos = Math.min(info.from + Math.max(0, target.col - 1), info.to);
    view.dispatch({
      selection: { anchor: pos },
      effects: [EditorView.scrollIntoView(pos, { y: "center" }), setJumpLine.of(ln)],
    });
    window.setTimeout(() => {
      if (viewRef.current === view) view.dispatch({ effects: setJumpLine.of(null) });
    }, 1200);
  }, [target]);

  return <div className="editor-host" ref={host} />;
}
