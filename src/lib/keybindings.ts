// Keyboard shortcuts: recorded, persisted, and matched the way VS Code / Visual
// Studio / Cursor users expect (Ctrl on Windows/Linux, Cmd on macOS are the same
// "primary" modifier).

export const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

export type ActionId =
  | "quickOpen"
  | "searchProject"
  | "gotoSymbol"
  | "gotoDefinition"
  | "findReferences"
  | "findInFile"
  | "navBack"
  | "navForward"
  | "toggleSidebar"
  | "closeTab"
  | "nextTab"
  | "prevTab"
  | "openProject"
  | "reloadProject";

export const ACTIONS: { id: ActionId; label: string; hint: string }[] = [
  { id: "quickOpen", label: "快速打开文件", hint: "按文件名跳转" },
  { id: "searchProject", label: "在项目中查找", hint: "全项目文本搜索" },
  { id: "gotoSymbol", label: "转到符号", hint: "跨文件搜索类/方法/字段" },
  { id: "gotoDefinition", label: "转到定义", hint: "光标处标识符的声明位置" },
  { id: "findReferences", label: "查找引用", hint: "光标处标识符的所有使用位置" },
  { id: "findInFile", label: "在当前文件内查找", hint: "打开编辑器查找栏" },
  { id: "navBack", label: "后退", hint: "回到上一个位置" },
  { id: "navForward", label: "前进", hint: "回到下一个位置" },
  { id: "toggleSidebar", label: "显示/隐藏侧栏", hint: "文件、搜索、引用面板" },
  { id: "closeTab", label: "关闭当前标签", hint: "" },
  { id: "nextTab", label: "下一个标签", hint: "" },
  { id: "prevTab", label: "上一个标签", hint: "" },
  { id: "openProject", label: "打开 Unity 项目", hint: "" },
  { id: "reloadProject", label: "重新加载项目索引", hint: "" },
];

export type Binding = { action: ActionId; combo: string };

export const DEFAULT_BINDINGS: Binding[] = [
  { action: "quickOpen", combo: "Alt+Shift+O" },
  { action: "searchProject", combo: "Mod+Shift+F" },
  { action: "gotoSymbol", combo: "Mod+T" },
  { action: "gotoDefinition", combo: "F12" },
  { action: "findReferences", combo: "Shift+F12" },
  { action: "findInFile", combo: "Mod+F" },
  { action: "navBack", combo: "Alt+Left" },
  { action: "navForward", combo: "Alt+Right" },
  { action: "toggleSidebar", combo: "Mod+B" },
  { action: "closeTab", combo: "Mod+W" },
  { action: "nextTab", combo: "Ctrl+Tab" },
  { action: "prevTab", combo: "Ctrl+Shift+Tab" },
  { action: "openProject", combo: "Mod+O" },
  { action: "reloadProject", combo: "Mod+Shift+R" },
];

export type ParsedCombo = {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
};

const KEY_ALIASES: Record<string, string> = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  Escape: "Esc",
  " ": "Space",
  Spacebar: "Space",
  Delete: "Del",
  Return: "Enter",
};

export function normalizeKey(key: string): string {
  if (KEY_ALIASES[key]) return KEY_ALIASES[key];
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function parseCombo(combo: string): ParsedCombo | null {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const parsed: ParsedCombo = { mod: false, ctrl: false, alt: false, shift: false, key: "" };
  for (const part of parts) {
    const p = part.toLowerCase();
    if (p === "mod" || p === "cmd" || p === "command" || p === "meta") parsed.mod = true;
    else if (p === "ctrl" || p === "control") parsed.ctrl = true;
    else if (p === "alt" || p === "option") parsed.alt = true;
    else if (p === "shift") parsed.shift = true;
    else parsed.key = part;
  }
  return parsed.key ? parsed : null;
}

/** Human readable, per-platform label. */
export function formatCombo(combo: string): string {
  const parsed = parseCombo(combo);
  if (!parsed) return combo;
  const out: string[] = [];
  if (parsed.mod) out.push(isMac ? "⌘" : "Ctrl");
  if (parsed.ctrl) out.push(isMac ? "⌃" : "Ctrl");
  if (parsed.alt) out.push(isMac ? "⌥" : "Alt");
  if (parsed.shift) out.push(isMac ? "⇧" : "Shift");
  out.push(parsed.key);
  return out.join(isMac ? "" : "+");
}

export function comboFromEvent(e: KeyboardEvent): string | null {
  const key = normalizeKey(e.key);
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const parts: string[] = [];
  const primary = isMac ? e.metaKey : e.ctrlKey;
  if (primary) parts.push("Mod");
  if (isMac && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

export function eventMatches(combo: ParsedCombo, e: KeyboardEvent): boolean {
  const primary = isMac ? e.metaKey : e.ctrlKey;
  const wantPrimary = combo.mod || (combo.ctrl && !isMac);
  if (primary !== wantPrimary) return false;
  if (isMac) {
    if (e.ctrlKey !== combo.ctrl) return false;
    if (e.metaKey !== combo.mod) return false;
  }
  if (e.altKey !== combo.alt) return false;
  if (e.shiftKey !== combo.shift) return false;
  return normalizeKey(e.key).toLowerCase() === combo.key.toLowerCase();
}

const STORAGE_KEY = "miniide.keybindings.v1";

/**
 * Shortcuts that used to ship as the default. A stored value equal to one of
 * these was almost certainly never chosen on purpose, so the new default takes
 * over — otherwise changing a default could never reach anyone who has ever
 * opened the app.
 */
const SUPERSEDED: Partial<Record<ActionId, string[]>> = {
  quickOpen: ["Mod+P"],
};

export function loadBindings(): Binding[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_BINDINGS.map((b) => ({ ...b }));
    const parsed = JSON.parse(raw) as Binding[];
    if (!Array.isArray(parsed)) return DEFAULT_BINDINGS.map((b) => ({ ...b }));
    // Keep any new actions we have added since the user last saved.
    const byAction = new Map(parsed.map((b) => [b.action, b.combo]));
    return DEFAULT_BINDINGS.map((d) => {
      const stored = byAction.get(d.action);
      const obsolete = stored !== undefined && (SUPERSEDED[d.action] ?? []).includes(stored);
      return { action: d.action, combo: obsolete ? d.combo : stored ?? d.combo };
    });
  } catch {
    return DEFAULT_BINDINGS.map((b) => ({ ...b }));
  }
}

export function saveBindings(bindings: Binding[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
}

export function findDuplicate(bindings: Binding[], combo: string): Binding | null {
  const target = parseCombo(combo);
  if (!target) return null;
  for (const b of bindings) {
    const parsed = parseCombo(b.combo);
    if (
      parsed &&
      parsed.key.toLowerCase() === target.key.toLowerCase() &&
      parsed.mod === target.mod &&
      parsed.ctrl === target.ctrl &&
      parsed.alt === target.alt &&
      parsed.shift === target.shift
    ) {
      return b;
    }
  }
  return null;
}
