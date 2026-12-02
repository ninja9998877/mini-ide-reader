import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  api,
  type DefinitionResult,
  type FileNode,
  type ProjectInfo,
  type SearchOpts,
  type SearchResult,
  type SymbolDto,
} from "./lib/api";
import {
  ACTIONS,
  DEFAULT_BINDINGS,
  eventMatches,
  formatCombo,
  comboFromEvent,
  loadBindings,
  saveBindings,
  parseCombo,
  findDuplicate,
  type ActionId,
  type Binding,
} from "./lib/keybindings";
import { CodeEditor, type EditorBridge } from "./components/CodeEditor";
import { ContextMenu } from "./components/ContextMenu";
import { KeybindingsDialog } from "./components/KeybindingsDialog";
import { Palette, type PaletteItem } from "./components/Palette";
import { FileTree, type FlatNode } from "./components/FileTree";
import { Welcome } from "./components/Welcome";
import { ResultsList } from "./components/ResultsList";
import { Outline } from "./components/Outline";
import { Logo } from "./components/Logo";

type Tab = { rel: string; name: string };

type SearchState = {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  glob: string;
  result: SearchResult | null;
  busy: boolean;
  error: string | null;
};

type RefState = {
  word: string;
  result: SearchResult | null;
  busy: boolean;
  origin: { rel: string; line: number; col: number } | null;
};

const RECENT_KEY = "miniide.recent.v1";

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function rememberRecent(root: string) {
  const list = loadRecent().filter((r) => r !== root);
  list.unshift(root);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
}

function flatten(nodes: FileNode[], depth = 0, out: FlatNode[] = []): FlatNode[] {
  for (const n of nodes) {
    out.push({ node: n, depth });
    if (n.is_dir && n.children.length) flatten(n.children, depth + 1, out);
  }
  return out;
}

function basename(rel: string) {
  return rel.split("/").pop() || rel;
}

/** Compare project roots regardless of separator style or trailing slash. */
function normalizePath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "class":
      return "类";
    case "struct":
      return "结构";
    case "interface":
      return "接口";
    case "enum":
      return "枚举";
    case "enummember":
      return "成员";
    case "record":
      return "记录";
    case "delegate":
      return "委托";
    case "method":
      return "方法";
    case "constructor":
      return "构造";
    case "property":
      return "属性";
    case "field":
      return "字段";
    case "event":
      return "事件";
    case "namespace":
      return "命名空间";
    case "operator":
      return "运算符";
    case "indexer":
      return "索引器";
    default:
      return kind;
  }
}

export default function App() {
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecent());

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [docText, setDocText] = useState("");
  const [docSymbols, setDocSymbols] = useState<SymbolDto[]>([]);
  const [target, setTarget] = useState<{ line: number; col: number; nonce: number } | null>(null);

  const [nav, setNav] = useState<{ entries: { rel: string; line: number; col: number }[]; index: number }>(
    { entries: [], index: -1 },
  );
  const history = nav.entries;
  const histIndex = nav.index;

  const [view, setView] = useState<"files" | "search" | "refs">("files");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [treeFilter, setTreeFilter] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [search, setSearch] = useState<SearchState>({
    query: "",
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    glob: "",
    result: null,
    busy: false,
    error: null,
  });
  const [refs, setRefs] = useState<RefState>({ word: "", result: null, busy: false, origin: null });

  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [palette, setPalette] = useState<"file" | "symbol" | "definition" | null>(null);
  const [defResult, setDefResult] = useState<DefinitionResult | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [bindings, setBindings] = useState<Binding[]>(() => loadBindings());
  const [toast, setToast] = useState<string | null>(null);

  const bridge = useRef<EditorBridge | null>(null);
  /** `openFile` is defined after the project loader but the loader needs it. */
  const openFileRef = useRef<
    | ((rel: string, line?: number, col?: number, opts?: { record?: boolean; focus?: boolean }) => Promise<void>)
    | null
  >(null);
  /** Text of virtual tabs (Unity API pages), keyed by their pseudo path. */
  const virtualDocs = useRef(new Map<string, string>());
  const toastTimer = useRef<number | undefined>(undefined);
  /** Debounce for "caret came to rest" history entries. */
  const restTimer = useRef<number | undefined>(undefined);
  /** Bumped by programmatic navigation so the caret move it causes is not recorded. */
  const navEpoch = useRef(0);
  const activeRef = useRef<string | null>(null);
  activeRef.current = active;
  /** Latest loaded project, for handlers that outlive a render. */
  const projectRef = useRef<ProjectInfo | null>(null);
  projectRef.current = project;

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => () => window.clearTimeout(restTimer.current), []);

  /* ---------------- project ---------------- */

  const applyProject = useCallback((info: ProjectInfo) => {
    setProject(info);
    setTabs([]);
    setActive(null);
    setDocText("");
    setDocSymbols([]);
    setNav({ entries: [], index: -1 });
    window.clearTimeout(restTimer.current);
    setSearch((s) => ({ ...s, result: null, query: s.query }));
    setRefs({ word: "", result: null, busy: false, origin: null });
    // Open with Assets expanded so the code is one click away.
    setExpanded(new Set(["Assets"]));
    rememberRecent(info.root);
    setRecent(loadRecent());
  }, []);

  const loadProject = useCallback(
    async (root: string, openAfter?: { rel: string; line: number; col: number }, fresh = false) => {
      setLoading(true);
      try {
        const info = await api.loadProject(root, fresh);
        applyProject(info);
        if (info.warnings.length) notify(info.warnings.join("；"));
        else if (info.from_cache)
          notify(`从缓存恢复索引：${info.file_count} 文件 / ${info.symbol_count} 符号 · ${info.index_ms}ms`);
        else notify(`索引完成：${info.file_count} 文件 / ${info.symbol_count} 符号 · ${info.index_ms}ms`);

        // Second phase: pull in Library/PackageCache so F12 reaches ugui,
        // TextMeshPro, Timeline… without slowing down the initial open.
        void (async () => {
          try {
            const [added, symbols2] = await api.indexPackages();
            if (!added) return;
            const refreshed = await api.projectInfo();
            if (!refreshed) return;
            setProject(refreshed);
            notify(`包源码：${added} 文件 / 共 ${symbols2} 符号`);
          } catch {
            /* package sources are a bonus, never a blocker */
          }
        })();

        // A file named on the command line (double-clicked in Unity/Explorer)
        // opens once its project is indexed. Not a history step: it is where
        // the session starts.
        if (openAfter) {
          await openFileRef.current?.(openAfter.rel, openAfter.line, openAfter.col, { record: false });
        }
      } catch (err) {
        notify(String(err));
      } finally {
        setLoading(false);
      }
    },
    [applyProject, notify],
  );

  const pickProject = useCallback(async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: "选择 Unity 项目目录（包含 Assets）" });
      if (typeof picked === "string") await loadProject(picked);
    } catch (err) {
      notify(String(err));
    }
  }, [loadProject, notify]);

  /// "重新索引": drop the disk cache so the rebuild is real.
  const reloadProject = useCallback(async () => {
    if (!project) return;
    await loadProject(project.root, undefined, true);
  }, [project, loadProject]);

  /** Open a project from a `startup-open` event, reusing it when it is already loaded. */
  const openStartupRequest = useCallback(
    async (req: { root: string | null; rel: string | null; line: number; col: number }) => {
      if (!req.root) return;
      const openAfter = req.rel !== null ? { rel: req.rel, line: req.line, col: req.col } : undefined;
      const current = projectRef.current;
      if (current && normalizePath(current.root) === normalizePath(req.root)) {
        if (openAfter) {
          await openFileRef.current?.(openAfter.rel, openAfter.line, openAfter.col, { record: false });
        }
        return;
      }
      await loadProject(req.root, openAfter);
    },
    [loadProject],
  );

  // Restore the previous session's project on first paint, unless the command
  // line named a project folder or a file (Unity/Explorer double-click).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const fromArgs = await api.startupRequest();
        if (cancelled) return;
        if (fromArgs.root) {
          await openStartupRequest(fromArgs);
          return;
        }
      } catch {
        /* command not available yet: fall through to the recent list */
      }
      const last = loadRecent()[0];
      if (last && !cancelled) void loadProject(last);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A second launch (Unity/Explorer double-click while MiniIDE is open) is
  // forwarded here by the single-instance plugin instead of opening a new window.
  useEffect(() => {
    let un: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      un = await listen<{ root: string | null; rel: string | null; line: number; col: number }>(
        "startup-open",
        (ev) => void openStartupRequest(ev.payload),
      );
    })();
    return () => un?.();
  }, [openStartupRequest]);

  /* ---------------- navigation ---------------- */

  const pushHistory = useCallback((entry: { rel: string; line: number; col: number }) => {
    setNav((nav) => {
      const base = nav.index >= 0 ? nav.entries.slice(0, nav.index + 1) : [];
      const last = base[base.length - 1];
      if (last && last.rel === entry.rel && last.line === entry.line) return nav;
      const entries = [...base, entry].slice(-200);
      return { entries, index: entries.length - 1 };
    });
  }, []);

  const openFile = useCallback(
    async (rel: string, line = 1, col = 1, opts: { record?: boolean; focus?: boolean } = {}) => {
      const { record = true, focus = true } = opts;
      const virtual = virtualDocs.current.get(rel);
      let text: string;
      if (virtual !== undefined) {
        text = virtual;
      } else {
        try {
          text = await api.readFile(rel);
        } catch (err) {
          notify(String(err));
          return;
        }
      }
      setTabs((t) => (t.some((x) => x.rel === rel) ? t : [...t, { rel, name: basename(rel) }]));
      setActive(rel);
      setDocText(text);
      setCursor({ line, col });
      setTarget({ line, col, nonce: Date.now() + Math.random() });
      if (record) pushHistory({ rel, line, col });
      else navEpoch.current += 1;
      // Reveal the file in the tree.
      setExpanded((prev) => {
        const next = new Set(prev);
        const parts = rel.split("/");
        for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join("/"));
        return next;
      });
      if (focus) window.setTimeout(() => bridge.current?.goto(line, col), 60);
      if (virtual !== undefined) {
        setDocSymbols([]);
        return;
      }
      try {
        const syms = await api.fileSymbols(rel);
        setDocSymbols(syms);
      } catch {
        setDocSymbols([]);
      }
    },
    [notify, pushHistory],
  );
  openFileRef.current = openFile;

  /** Open a tab whose content is produced on demand (Unity API pages). */
  const openVirtual = useCallback(
    async (rel: string, name: string, load: () => Promise<string>) => {
      let text: string;
      try {
        text = await load();
      } catch (err) {
        notify(String(err));
        return;
      }
      virtualDocs.current.set(rel, text);
      setTabs((t) => {
        const exists = t.find((x) => x.rel === rel);
        if (exists) return t.map((x) => (x.rel === rel ? { rel, name } : x));
        return [...t, { rel, name }];
      });
      setActive(rel);
      setDocText(text);
        setDocSymbols([]);
        setCursor({ line: 1, col: 1 });
        setTarget({ line: 1, col: 1, nonce: Date.now() + Math.random() });
        pushHistory({ rel, line: 1, col: 1 });
        navEpoch.current += 1;
    },
    [notify, pushHistory],
  );

  /**
   * "Caret came to rest" history, the way VS Code behaves: moving the caret and
   * leaving it alone for a moment is itself a navigable step. Without this you
   * could never go back to where you were reading inside the same file.
   */
  const onCursorMoved = useCallback(
    (line: number, col: number) => {
      setCursor({ line, col });
      const epoch = navEpoch.current;
      const rel = activeRef.current;
      window.clearTimeout(restTimer.current);
      restTimer.current = window.setTimeout(() => {
        // A jump (back/forward/open) happened in the meantime: that move belongs
        // to the navigation itself, not to the reader.
        if (epoch !== navEpoch.current || !rel || rel.startsWith("unity-api:")) return;
        pushHistory({ rel, line, col });
      }, 1000);
    },
    [pushHistory],
  );

  const goBack = useCallback(() => {
    if (nav.index <= 0) return;
    const index = nav.index - 1;
    const entry = nav.entries[index];
    setNav((n) => ({ ...n, index }));
    void openFile(entry.rel, entry.line, entry.col, { record: false });
  }, [nav, openFile]);

  const goForward = useCallback(() => {
    if (nav.index < 0 || nav.index >= nav.entries.length - 1) return;
    const index = nav.index + 1;
    const entry = nav.entries[index];
    setNav((n) => ({ ...n, index }));
    void openFile(entry.rel, entry.line, entry.col, { record: false });
  }, [nav, openFile]);

  const closeTab = useCallback(
    (rel: string) => {
      setTabs((t) => {
        const idx = t.findIndex((x) => x.rel === rel);
        const next = t.filter((x) => x.rel !== rel);
        if (active === rel) {
          const fallback = next[Math.min(idx, next.length - 1)];
          if (fallback) void openFile(fallback.rel, 1, 1, { record: false });
          else {
            setActive(null);
            setDocText("");
            setDocSymbols([]);
          }
        }
        return next;
      });
    },
    [active, openFile],
  );

  const cycleTab = useCallback(
    (dir: 1 | -1) => {
      if (tabs.length < 2) return;
      const idx = tabs.findIndex((t) => t.rel === active);
      const next = tabs[(idx + dir + tabs.length) % tabs.length];
      void openFile(next.rel, 1, 1, { record: false });
    },
    [tabs, active, openFile],
  );

  /* ---------------- definition / references ---------------- */

  const gotoDefinition = useCallback(
    async (line: number, col: number) => {
      if (!active) return;
      try {
        // Engine API pages are plain text: resolve the word directly instead of
        // asking the project symbol table, which never contains them.
        if (active.startsWith("unity-api:")) {
          const word = bridge.current?.wordAtCursor() ?? "";
          const page = word ? await api.apiPageFor(word).catch(() => null) : null;
          if (page) {
            await openVirtual(`unity-api:${word}`, `Unity API · ${word}`, () => Promise.resolve(page));
            return;
          }
          // Members only exist inside their type's page; there is no source to go to.
          notify(word ? `“${word}” 是 API 文档里的成员，没有可跳转的源码` : "光标处没有可跳转的标识符");
          return;
        }
        const res = await api.definition(active, line, col);
        if (!res.candidates.length) {
          // Nothing in the project declares it: it may still be a Unity engine
          // type or member, which ships as DLL + XML docs rather than source.
          const page = await api.apiPageAt(active, line, col).catch(() => null);
          if (page) {
            await openVirtual(
              `unity-api:${res.word || "page"}`,
              `Unity API · ${res.word}`,
              () => Promise.resolve(page),
            );
            return;
          }
          notify(res.word ? `没有找到 “${res.word}” 的声明` : "光标处没有可跳转的标识符");
          return;
        }
        if (res.candidates.length === 1) {
          const c = res.candidates[0].symbol;
          await openFile(c.file_rel, c.line, 1);
          return;
        }
        setDefResult(res);
        setPalette("definition");
      } catch (err) {
        notify(String(err));
      }
    },
    [active, notify, openFile, openVirtual],
  );

  const findReferences = useCallback(
    async (line: number, col: number) => {
      if (!active) return;
      setRefs({ word: "", result: null, busy: true, origin: { rel: active, line, col } });
      setView("refs");
      setSidebarOpen(true);
      try {
        const res = await api.references(active, line, col, 500);
        const word = await api
          .definition(active, line, col)
          .then((d) => d.word)
          .catch(() => "");
        setRefs({ word, result: res, busy: false, origin: { rel: active, line, col } });
        if (!res.total) notify(word ? `“${word}” 没有被引用` : "光标处没有可查找的标识符");
      } catch (err) {
        setRefs({ word: "", result: null, busy: false, origin: null });
        notify(String(err));
      }
    },
    [active, notify],
  );

  const cursorPos = useCallback((): { line: number; col: number } => {
    return bridge.current?.cursor() ?? cursor;
  }, [cursor]);

  /* ---------------- search ---------------- */

  const searchSeq = useRef(0);
  const runSearch = useCallback(
    async (state: SearchState) => {
      if (!state.query.trim()) {
        setSearch((s) => ({ ...s, result: null, error: null }));
        return;
      }
      const seq = ++searchSeq.current;
      setSearch((s) => ({ ...s, busy: true, error: null }));
      const opts: SearchOpts = {
        case_sensitive: state.caseSensitive,
        whole_word: state.wholeWord,
        regex: state.regex,
        file_glob: state.glob || undefined,
        limit: 2000,
      };
      try {
        const res = await api.search(state.query, opts);
        if (seq !== searchSeq.current) return;
        setSearch((s) => ({ ...s, result: res, busy: false, error: null }));
      } catch (err) {
        if (seq !== searchSeq.current) return;
        setSearch((s) => ({ ...s, busy: false, error: String(err), result: null }));
      }
    },
    [],
  );

  // Debounced live search while typing.
  useEffect(() => {
    if (view !== "search") return;
    if (!search.query.trim()) return;
    const id = window.setTimeout(() => void runSearch(search), 260);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.query, search.caseSensitive, search.wholeWord, search.regex, search.glob, view]);

  /* ---------------- palette items ---------------- */

  const fileItems = useMemo<PaletteItem[]>(() => {
    if (!project) return [];
    return flatten(project.tree)
      .filter((n) => !n.node.is_dir)
      .map((n) => ({ key: n.node.rel, label: basename(n.node.rel), sub: n.node.rel, ext: n.node.ext }));
  }, [project]);


  /**
   * Go-to-symbol asks the backend per keystroke. The old approach shipped every
   * symbol at startup — 123 MB of JSON and over a second on a 300k-symbol
   * project, paid on every open whether or not the palette was ever used.
   */
  const remoteSymbols = useCallback(async (query: string): Promise<PaletteItem[]> => {
    try {
      const found = await api.findSymbols(query, 200);
      return found.map((s) => ({
        key: `${s.file_rel}:${s.line}:${s.id}`,
        label: s.name,
        sub: s.container || s.ns || s.file_rel,
        kind: s.kind,
        file: s.file_rel,
      }));
    } catch {
      return [];
    }
  }, []);

  const definitionItems = useMemo<PaletteItem[]>(() => {
    if (!defResult) return [];
    return defResult.candidates.map((c) => ({
      key: String(c.symbol.id),
      label: c.symbol.name,
      sub: `${c.symbol.container || c.symbol.ns}${c.reason ? `  ·  ${c.reason}` : ""}`,
      kind: c.symbol.kind,
      file: `${c.symbol.file_rel}:${c.symbol.line}`,
    }));
  }, [defResult]);

  /* ---------------- keybindings dispatch ---------------- */

  const comboToAction = useMemo(() => {
    const map: { combo: ReturnType<typeof parseCombo>; action: ActionId }[] = [];
    for (const b of bindings) {
      const parsed = parseCombo(b.combo);
      if (parsed) map.push({ combo: parsed, action: b.action });
    }
    return map;
  }, [bindings]);

  const dispatch = useCallback(
    (action: ActionId) => {
      switch (action) {
        case "quickOpen":
          setPalette("file");
          break;
        case "searchProject":
          setView("search");
          setSidebarOpen(true);
          window.setTimeout(() => document.getElementById("project-search-input")?.focus(), 30);
          break;
        case "gotoSymbol":
          setPalette("symbol");
          break;
        case "gotoDefinition": {
          const p = cursorPos();
          void gotoDefinition(p.line, p.col);
          break;
        }
        case "findReferences": {
          const p = cursorPos();
          void findReferences(p.line, p.col);
          break;
        }
        case "findInFile":
          bridge.current?.openSearch();
          break;
        case "navBack":
          goBack();
          break;
        case "navForward":
          goForward();
          break;
        case "toggleSidebar":
          setSidebarOpen((v) => !v);
          break;
        case "closeTab":
          if (active) closeTab(active);
          break;
        case "nextTab":
          cycleTab(1);
          break;
        case "prevTab":
          cycleTab(-1);
          break;
        case "openProject":
          void pickProject();
          break;
        case "reloadProject":
          void reloadProject();
          break;
      }
    },
    [
      cursorPos,
      gotoDefinition,
      findReferences,
      goBack,
      goForward,
      active,
      closeTab,
      cycleTab,
      pickProject,
      reloadProject,
    ],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showKeys || palette) return;
      const target = e.target as HTMLElement | null;
      // The code editor is a focusable read-only surface, not a text field:
      // treat it like the document body so plain keys still reach it.
      const inEditor = !!target?.closest?.(".cm-editor");
      const typing =
        !inEditor &&
        !!target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      for (const { combo, action } of comboToAction) {
        if (!combo || !eventMatches(combo, e)) continue;
        // While typing, only modifier chords with Ctrl/Alt/Meta are shortcuts.
        e.preventDefault();
        e.stopPropagation();
        if (typing) {
          const chord = e.ctrlKey || e.metaKey || e.altKey || e.key.startsWith("F");
          if (!chord) return;
          if (action === "findInFile") {
            bridge.current?.openSearch();
            return;
          }
        }
        dispatch(action);
        return;
      }

      // Mouse-free extras that people expect but that are not rebindable.
      if (e.key === "Escape" && view !== "files") {
        // Let CodeMirror close its own panels first.
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [comboToAction, dispatch, showKeys, palette, view]);

  // Browser-style mouse back/forward buttons.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener("mouseup", onDown);
    return () => window.removeEventListener("mouseup", onDown);
  }, [goBack, goForward]);

  const updateBindings = useCallback((next: Binding[]) => {
    setBindings(next);
    saveBindings(next);
  }, []);

  /* ---------------- render helpers ---------------- */

  const crumbs = useMemo(() => {
    if (!active) return [];
    const parts = active.split("/");
    return parts;
  }, [active]);

  const currentSymbol = useMemo(() => {
    if (!docSymbols.length) return null;
    let best: SymbolDto | null = null;
    let bestSpan = Number.MAX_SAFE_INTEGER;
    for (const s of docSymbols) {
      if (s.line <= cursor.line && cursor.line <= Math.max(s.line, s.end_line)) {
        const span = Math.max(s.line, s.end_line) - s.line;
        if (span <= bestSpan) {
          best = s;
          bestSpan = span;
        }
      }
    }
    return best;
  }, [docSymbols, cursor.line]);

  const jumpTo = useCallback(
    (rel: string, line: number, col = 1) => {
      void openFile(rel, line, col);
    },
    [openFile],
  );

  const canBack = histIndex > 0;
  const canForward = histIndex >= 0 && histIndex < history.length - 1;

  return (
    <div className="app">
      <div className="titlebar" data-tauri-drag-region>
        <span className="brand">
          <Logo size={15} />
          MiniIDE
        </span>
        {project && (
          <span className="project">
            <span>{project.name}</span>
            {project.unity_version && <span className="dim">Unity {project.unity_version}</span>}
            <span className="path" title={project.root}>
              {project.root}
            </span>
          </span>
        )}
        <span className="spacer" />
        <button className="icon-btn" title={`后退 (${formatCombo(bindings.find((b) => b.action === "navBack")?.combo || "Alt+Left")})`} disabled={!canBack} onClick={goBack}>
          ←
        </button>
        <button className="icon-btn" title={`前进 (${formatCombo(bindings.find((b) => b.action === "navForward")?.combo || "Alt+Right")})`} disabled={!canForward} onClick={goForward}>
          →
        </button>
        <button className="icon-btn" title={`打开项目 (${formatCombo(bindings.find((b) => b.action === "openProject")?.combo || "Mod+O")})`} onClick={() => void pickProject()}>
          📂
        </button>
        <button className="icon-btn" title={`重新索引 (${formatCombo(bindings.find((b) => b.action === "reloadProject")?.combo || "Mod+Shift+R")})`} disabled={!project} onClick={() => void reloadProject()}>
          ⟳
        </button>
        <button className="icon-btn" title="快捷键设置" onClick={() => setShowKeys(true)}>
          ⌨
        </button>
      </div>

      <div className="body">
        <div className="activity">
          <button className={view === "files" ? "active" : ""} title="资源管理器" onClick={() => { setView("files"); setSidebarOpen(true); }}>
            🗂
          </button>
          <button className={view === "search" ? "active" : ""} title={`查找 (${formatCombo(bindings.find((b) => b.action === "searchProject")?.combo || "Mod+Shift+F")})`} onClick={() => { setView("search"); setSidebarOpen(true); }}>
            🔍
          </button>
          <button className={view === "refs" ? "active" : ""} title={`引用 (${formatCombo(bindings.find((b) => b.action === "findReferences")?.combo || "Shift+F12")})`} onClick={() => { setView("refs"); setSidebarOpen(true); }}>
            🧷
          </button>
        </div>

        {sidebarOpen && (
          <div className="sidebar">
            {view === "files" && (
              <>
                <div className="sidebar-head">
                  <span>资源管理器</span>
                  <span className="spacer" />
                  <button className="icon-btn" title="全部折叠" onClick={() => setExpanded(new Set())}>
                    ⊟
                  </button>
                  <button className="icon-btn" title="全部展开" onClick={() => setExpanded(new Set(flatten(project?.tree ?? []).filter((n) => n.node.is_dir).map((n) => n.node.rel)))}>
                    ⊞
                  </button>
                </div>
                <div className="sidebar-field">
                  <span>🔎</span>
                  <input
                    placeholder="按文件名过滤"
                    value={treeFilter}
                    onChange={(e) => setTreeFilter(e.target.value)}
                  />
                  {treeFilter && (
                    <button className="clear" onClick={() => setTreeFilter("")}>
                      ✕
                    </button>
                  )}
                </div>
                <div className="sidebar-body">
                  {project ? (
                    <FileTree
                      nodes={project.tree}
                      expanded={expanded}
                      onToggle={(rel) =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(rel)) next.delete(rel);
                          else next.add(rel);
                          return next;
                        })
                      }
                      activeRel={active}
                      filter={treeFilter}
                      onOpen={(rel, line) => void openFile(rel, line ?? 1, 1)}
                    />
                  ) : (
                    <div className="hint-line">还没有打开项目。点击“打开 Unity 项目”选择包含 Assets 的目录。</div>
                  )}
                </div>
                {active && docSymbols.length > 0 && (
                  <>
                    <div className="sidebar-head" style={{ borderTop: "1px solid var(--border)" }}>
                      <span>大纲</span>
                      <span className="spacer" />
                      <span className="dim">{docSymbols.length}</span>
                    </div>
                    <div className="sidebar-body" style={{ maxHeight: "40%" }}>
                      <Outline symbols={docSymbols} onPick={(s) => jumpTo(s.file_rel, s.line)} />
                    </div>
                  </>
                )}
              </>
            )}

            {view === "search" && (
              <>
                <div className="sidebar-head">
                  <span>查找</span>
                </div>
                <div className="sidebar-field">
                  <span>🔍</span>
                  <input
                    id="project-search-input"
                    placeholder="在项目中查找"
                    value={search.query}
                    onChange={(e) => setSearch((s) => ({ ...s, query: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void runSearch(search);
                    }}
                  />
                  {search.query && (
                    <button className="clear" onClick={() => setSearch((s) => ({ ...s, query: "", result: null }))}>
                      ✕
                    </button>
                  )}
                </div>
                <div className="search-options">
                  <button className={`toggle ${search.caseSensitive ? "on" : ""}`} onClick={() => setSearch((s) => ({ ...s, caseSensitive: !s.caseSensitive }))} title="区分大小写">
                    Aa
                  </button>
                  <button className={`toggle ${search.wholeWord ? "on" : ""}`} onClick={() => setSearch((s) => ({ ...s, wholeWord: !s.wholeWord }))} title="全字匹配">
                    ab|
                  </button>
                  <button className={`toggle ${search.regex ? "on" : ""}`} onClick={() => setSearch((s) => ({ ...s, regex: !s.regex }))} title="正则表达式">
                    .*
                  </button>
                  <input
                    className="toggle"
                    style={{ flex: 1, background: "#3c3c3c", border: "1px solid transparent", color: "#ddd", minWidth: 60, padding: "1px 6px", outline: "none" }}
                    placeholder="路径过滤"
                    value={search.glob}
                    onChange={(e) => setSearch((s) => ({ ...s, glob: e.target.value }))}
                  />
                </div>
                <div className="sidebar-body">
                  {search.error && <div className="hint-line" style={{ color: "#ff9a9a" }}>{search.error}</div>}
                  {search.busy && <div className="hint-line">搜索中…</div>}
                  {!search.busy && search.result && (
                    <>
                      <div className="hint-line">
                        {search.result.total} 处匹配 · {search.result.files.length} 文件 · {search.result.elapsed_ms}ms
                        {search.result.truncated && " · 结果已截断"}
                      </div>
                      <ResultsList result={search.result} query={search.query} onOpen={(rel, hit) => jumpTo(rel, hit.line, hit.col)} />
                    </>
                  )}
                  {!search.busy && !search.result && !search.error && <div className="hint-line">输入关键字开始搜索。支持 Aa 大小写、全字匹配与正则。</div>}
                </div>
              </>
            )}

            {view === "refs" && (
              <>
                <div className="sidebar-head">
                  <span>引用</span>
                  <span className="spacer" />
                  {refs.origin && (
                    <button
                      className="icon-btn"
                      title="重新查找当前位置的引用"
                      onClick={() => void findReferences(refs.origin!.line, refs.origin!.col)}
                    >
                      ⟳
                    </button>
                  )}
                </div>
                <div className="sidebar-body">
                  {refs.busy && <div className="hint-line">查找中…</div>}
                  {!refs.busy && !refs.origin && <div className="hint-line">把光标放在某个类或方法上，按 Shift+F12（可在快捷键设置中修改）查找引用。</div>}
                  {!refs.busy && refs.result && (
                    <>
                      <div className="hint-line">
                        {refs.word ? `“${refs.word}”` : "标识符"} · {refs.result.total} 处 · {refs.result.files_scanned} 文件扫描 · {refs.result.elapsed_ms}ms
                        {refs.result.truncated && " · 结果已截断"}
                      </div>
                      <ResultsList
                        result={refs.result}
                        query={refs.word}
                        onOpen={(rel, hit) => jumpTo(rel, hit.line, hit.col)}
                      />
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div className="main-wrap">
          {project ? (
            <>
              <div className="tabbar">
                {tabs.map((tab) => (
                  <div
                    key={tab.rel}
                    className={`tab ${tab.rel === active ? "active" : ""}`}
                    onClick={() => void openFile(tab.rel, 1, 1, { record: false })}
                    title={tab.rel}
                    onAuxClick={(e) => {
                      if (e.button === 1) closeTab(tab.rel);
                    }}
                  >
                    <span className="nm">{tab.name}</span>
                    <button
                      className="close"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(tab.rel);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              {active && (
                <div className="breadcrumb">
                  {crumbs.map((c, i) => (
                    <span key={i} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      {i > 0 && <span className="sep">›</span>}
                      <span className="crumb">{c}</span>
                    </span>
                  ))}
                  {currentSymbol && (
                    <>
                      <span className="sep">›</span>
                      <span className="crumb link" onClick={() => jumpTo(currentSymbol.file_rel, currentSymbol.line)}>
                        {currentSymbol.container ? `${currentSymbol.container}.` : ""}
                        {currentSymbol.name}
                      </span>
                      <span className="kind">{kindLabel(currentSymbol.kind)}</span>
                    </>
                  )}
                </div>
              )}

              <div className="editor-host" style={{ display: active ? "flex" : "none", flex: 1, minHeight: 0 }}>
                {active && (
                  <CodeEditor
                    key={active}
                    rel={active}
                    text={docText}
                    target={target}
                    onCursorMove={onCursorMoved}
                    onGotoDefinition={(line, col) => void gotoDefinition(line, col)}
                    onBridge={(b) => {
                      bridge.current = b;
                    }}
                    onEscape={() => undefined}
                    onContextMenu={(x, y) => setContextMenu({ x, y })}
                  />
                )}
              </div>

              {!active && (
                <Welcome
                  projectName={project.name}
                  recent={recent}
                  onOpenProject={() => void pickProject()}
                  onOpenRecent={(root) => void loadProject(root)}
                  onQuickOpen={() => setPalette("file")}
                  bindings={bindings}
                />
              )}
            </>
          ) : (
            <Welcome
              projectName={null}
              recent={recent}
              onOpenProject={() => void pickProject()}
              onOpenRecent={(root) => void loadProject(root)}
              onQuickOpen={() => setPalette("file")}
              bindings={bindings}
            />
          )}

          {loading && (
            <div className="loading-veil">
              <span className="spinner" />
              <span>正在索引项目…</span>
            </div>
          )}
        </div>
      </div>

      <div className={`statusbar ${project ? "" : "plain"}`}>
        {project ? (
          <>
            <span>{project.file_count} 文件</span>
            <span>{project.symbol_count} 符号</span>
            <span title={project.from_cache ? "索引来自磁盘缓存，文件未变" : "本次启动重新解析了源码"}>
              索引 {project.index_ms}ms{project.from_cache ? " · 缓存" : ""}
            </span>
            <span className="spacer" />
            {active && (
              <>
                <span>
                  行 {cursor.line}，列 {cursor.col}
                </span>
                <span>{currentSymbol ? `${kindLabel(currentSymbol.kind)} ${currentSymbol.name}` : ""}</span>
              </>
            )}
            <span>Unity {project.unity_version || "?"}</span>
          </>
        ) : (
          <>
            <span>未加载项目</span>
            <span className="spacer" />
            <span>只读浏览 · 支持 Unity 项目</span>
          </>
        )}
      </div>

      {palette === "file" && (
        <Palette
          title="快速打开文件"
          placeholder="输入文件名，回车打开"
          items={fileItems}
          onClose={() => setPalette(null)}
          onPick={(item, query) => {
            setPalette(null);
            // `Foo.cs:12` — honour the position the user typed.
            const pos = /:(\d+)(?::(\d+))?$/.exec(query);
            jumpTo(item.key, pos ? Number(pos[1]) : 1, pos?.[2] ? Number(pos[2]) : 1);
          }}
        />
      )}

      {palette === "symbol" && (
        <Palette
          title="转到符号"
          placeholder="输入类名 / 方法名 / 字段名"
          items={[]}
          remote={remoteSymbols}
          onClose={() => setPalette(null)}
          onPick={(item) => {
            setPalette(null);
            const [rel, line] = item.key.split(":");
            jumpTo(rel, Number(line), 1);
          }}
        />
      )}

      {palette === "definition" && defResult && (
        <Palette
          title={`“${defResult.word}” 有多个声明`}
          placeholder="选择要跳转的声明"
          items={definitionItems}
          onClose={() => setPalette(null)}
          onPick={(item) => {
            const cand = defResult.candidates.find((c) => String(c.symbol.id) === item.key);
            setPalette(null);
            if (cand) jumpTo(cand.symbol.file_rel, cand.symbol.line, 1);
          }}
        />
      )}

      {contextMenu && active && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              label: "转到定义",
              hint: formatCombo(bindings.find((b) => b.action === "gotoDefinition")?.combo || "F12"),
              onSelect: () => void gotoDefinition(cursor.line, cursor.col),
            },
            {
              label: "查找引用",
              hint: formatCombo(bindings.find((b) => b.action === "findReferences")?.combo || "Shift+F12"),
              onSelect: () => void findReferences(cursor.line, cursor.col),
            },
            {
              label: "在当前文件内查找",
              hint: formatCombo(bindings.find((b) => b.action === "findInFile")?.combo || "Mod+F"),
              onSelect: () => bridge.current?.openSearch(),
            },
            {
              label: "转到符号…",
              hint: formatCombo(bindings.find((b) => b.action === "gotoSymbol")?.combo || "Mod+T"),
              onSelect: () => setPalette("symbol"),
            },
          ]}
        />
      )}

      {showKeys && (
        <KeybindingsDialog
          bindings={bindings}
          onClose={() => setShowKeys(false)}
          onSave={updateBindings}
          onReset={() => updateBindings(DEFAULT_BINDINGS.map((b) => ({ ...b })))}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export { formatCombo, findDuplicate, comboFromEvent, ACTIONS };
