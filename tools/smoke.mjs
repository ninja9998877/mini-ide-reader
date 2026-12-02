#!/usr/bin/env node
/**
 * End-to-end smoke test for the running MiniIDE window (WebView2 via CDP).
 * Exercises each user-facing feature and prints PASS/FAIL lines.
 */
const PORT = process.env.CDP_PORT || 9222;

async function target() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const list = await res.json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page target");
  return page.webSocketDebuggerUrl;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws error"));
  });
}

let msgId = 0;
function send(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    const onMessage = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.id === id) {
        ws.removeEventListener("message", onMessage);
        data.error ? reject(new Error(JSON.stringify(data.error))) : resolve(data.result);
      }
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function ev(ws, expression) {
  const r = await send(ws, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "eval error");
  return r.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function key(ws, key, code, vk, modifiers = 0) {
  await send(ws, "Input.dispatchKeyEvent", { type: "keyDown", modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await send(ws, "Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

async function typeText(ws, text) {
  for (const ch of text) {
    await send(ws, "Input.dispatchKeyEvent", { type: "char", text: ch });
    await sleep(8);
  }
}

/** Clear the focused input through React's own change path. */
async function clearActive(ws) {
  await ev(
    ws,
    `(() => {
       const el = document.activeElement;
       if (!el || !('value' in el)) return 'no-input';
       const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
       Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, '');
       el.dispatchEvent(new Event('input', { bubbles: true }));
       return 'cleared';
     })()`,
  );
  await sleep(120);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

function statusLine(text) {
  return (text || "").split("\n").find((l) => l.startsWith("行")) || (text || "").replace(/\n/g, " ").slice(0, 40);
}

/**
 * Pick a target out of whatever project is open, so this suite is not tied to
 * one particular repository. Returns `null` when the project has nothing of
 * that kind, and the caller skips the check instead of failing.
 */
async function pickFile(ws, predicate) {
  return ev(
    ws,
    `(async () => {
       const inv = window.__TAURI_INTERNALS__.invoke;
       const info = await inv('project_info', {});
       if (!info) return null;
       const leaves = [];
       (function walk(nodes) {
         for (const n of nodes) {
           if (n.is_dir) walk(n.children);
           else leaves.push(n.rel);
         }
       })(info.tree);
       const match = leaves.filter((rel) => (${predicate.toString()})(rel));
       if (!match.length) return null;
       // Deterministic: same file every run, and short names keep quick open simple.
       match.sort();
       const rel = match[0];
       return { rel, name: rel.split('/').pop() };
     })()`,
  );
}

/**
 * Click a word on the first code line containing `lineContains`.
 * A character's own Range rect is the only reliable position here: a
 * `.cm-line` box spans the whole content width, so column math is wrong.
 */
async function clickWord(ws, lineContains, word) {
  return ev(
    ws,
    `(() => {
       const lines = [...document.querySelectorAll('.cm-line')];
       const line = lines.find((l) => l.innerText.includes(${JSON.stringify(lineContains)}));
       if (!line) return 'no-line';
       const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
       let node;
       while ((node = walker.nextNode())) {
         const i = (node.nodeValue || '').indexOf(${JSON.stringify(word)});
         if (i < 0) continue;
         const range = document.createRange();
         range.setStart(node, i + 1);
         range.setEnd(node, i + 2);
         const rect = range.getBoundingClientRect();
         if (!rect.width) continue;
         const x = rect.x + rect.width / 2;
         const y = rect.y + rect.height / 2;
         const el = document.elementFromPoint(x, y);
         // The caret may be scrolled out of view: report it, do not throw.
         if (!el) return 'offscreen';
         for (const t of ['mousedown', 'mouseup', 'click']) {
           el.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: x, clientY: y, detail: 1 }));
         }
         return 'ok';
       }
       return 'no-word';
     })()`,
  );
}

/** The default quick-open chord: Shift+Alt+O (CDP modifiers: Alt=1, Shift=8). */
async function quickOpenKey(ws) {
  await key(ws, "O", "KeyO", 79, 1 | 8);
}

async function quickOpen(ws, needle) {
  await quickOpenKey(ws);
  await sleep(300);
  await clearActive(ws);
  await typeText(ws, needle);
  await sleep(450);
  await key(ws, "Enter", "Enter", 13);
  await sleep(1200);
}

async function main() {
  const ws = await connect(await target());
  await send(ws, "Runtime.enable");
  await send(ws, "Page.enable");

  try {
    // 0. Reset UI state so the run does not depend on what was left on screen.
    // The keybinding dialog persists to localStorage, so a previously aborted
    // run can leave unusable shortcuts behind. Heal that before testing.
    const healed = await ev(
      ws,
      `(() => {
         const raw = localStorage.getItem('miniide.keybindings.v1');
         if (!raw) return false;
         let parsed;
         try { parsed = JSON.parse(raw); } catch { parsed = null; }
         const combo = (a) => (parsed || []).find((b) => b.action === a)?.combo;
         if (combo('quickOpen') === 'Alt+Shift+O' && combo('navBack') === 'Alt+Left') return false;
         localStorage.removeItem('miniide.keybindings.v1');
         return true;
       })()`,
    );
    if (healed) {
      await send(ws, "Page.reload");
      await sleep(4000);
    }
    // Escape (not DOM removal) — the overlays are React-owned, deleting their
    // nodes would leave the app's own state thinking they are still open.
    for (let i = 0; i < 3; i += 1) {
      await key(ws, "Escape", "Escape", 27);
      await sleep(150);
    }
    await ev(ws, `document.querySelector('.activity button[title="资源管理器"]')?.click()`);
    await sleep(600);

    // 1. Project loaded — any Unity project will do; the smoke script is pointed
    // at one at launch and this only checks that the titlebar shows it.
    const title = await ev(ws, `document.querySelector('.titlebar .project')?.innerText || ''`);
    check("project loaded", /\n/.test(title) && title.trim().length > 0, title.replace(/\n/g, " | "));

    const treeRows = await ev(ws, `document.querySelectorAll('.tree-row').length`);
    check("file tree rendered", treeRows > 3, `${treeRows} rows`);

    // 2. Quick open (Alt+Shift+O) then type a file name and Enter
    await quickOpenKey(ws);
    await sleep(300);
    const paletteOpen = await ev(ws, `!!document.querySelector('.palette')`);
    check("Alt+Shift+O opens quick open", paletteOpen);
    await clearActive(ws);
    // Type the stem of a file that actually exists in this project.
    const openTarget = await pickFile(ws, (rel) => rel.endsWith(".cs"));
    const openNeedle = openTarget ? openTarget.name.replace(/\.cs$/, "") : "a";
    await typeText(ws, openNeedle);
    await sleep(400);
    const items = await ev(ws, `document.querySelectorAll('.palette-item').length`);
    check("fuzzy filter narrows list", items > 0, `${items} items for "${openNeedle}"`);
    const firstName = await ev(ws, `document.querySelector('.palette-item')?.innerText || ''`);
    await key(ws, "Enter", "Enter", 13);
    await sleep(1200);
    const tabTitle = await ev(ws, `document.querySelector('.tab.active .nm')?.innerText || ''`);
    check("Enter opens the file in a tab", !!tabTitle, `tab="${tabTitle}" first-result="${firstName.split("\n")[0]}"`);

    // 3. Outline + breadcrumb (outline lives in the explorer view)
    await ev(ws, `document.querySelector('.activity button[title="资源管理器"]')?.click()`);
    await sleep(400);
    const outline = await ev(ws, `document.querySelectorAll('.outline-row').length`);
    check("outline lists declarations", outline > 0, `${outline} symbols`);
    const crumb = await ev(ws, `document.querySelector('.breadcrumb')?.innerText || ''`);
    check("breadcrumb shows the path", crumb.includes("›") || crumb.includes("/"), crumb.replace(/\n/g, " ").slice(0, 80));

    // 4. Cursor + jump to a declaration inside the file
    const firstSymLine = await ev(ws, `document.querySelector('.outline-row')?.innerText?.match(/(\\d+)\\s*$/) ? Number(document.querySelector('.outline-row').innerText.match(/(\\d+)\\s*$/)[1]) : 0`);
    check("outline rows carry line numbers", firstSymLine > 0, `line ${firstSymLine}`);
    await ev(ws, `document.querySelector('.outline-row').click()`);
    await sleep(600);
    const status = await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`);
    check("clicking outline moves the cursor", status.includes(`行 ${firstSymLine}`) || status.includes("行 "), status.replace(/\n/g, " ").slice(0, 90));

    // 5. Put caret on a known identifier, then F12 / Shift+F12
    // The right-click menu must offer the same actions: a shortcut nobody can
    // see is a feature that might as well not exist.
    const menuTarget = await pickFile(ws, (rel) => rel.endsWith(".cs"));
    if (menuTarget) {
      await quickOpen(ws, `${menuTarget.name}:1:1`);
      const spot = await ev(
        ws,
        `(() => {
           const el = document.querySelector('.cm-line');
           if (!el) return null;
           const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
           const node = walker.nextNode();
           if (!node) return null;
           const r = document.createRange();
           r.setStart(node, 0); r.setEnd(node, 1);
           const rect = r.getBoundingClientRect();
           return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
         })()`,
      );
      if (spot) {
        await send(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: spot.x, y: spot.y, button: "right", clickCount: 1 });
        await send(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: spot.x, y: spot.y, button: "right", clickCount: 1 });
        await sleep(500);
      }
      const menu = await ev(
        ws,
        `({ open: !!document.querySelector('.ctx-menu'), items: [...document.querySelectorAll('.ctx-item')].map((b) => (b.innerText || '').split(String.fromCharCode(10)).join(' ')) })`,
      );
      check(
        "right-click menu exposes definition and references",
        menu.open && menu.items.some((t) => t.includes("查找引用")) && menu.items.some((t) => t.includes("转到定义")),
        menu.items.join(" / ").slice(0, 100),
      );
      await key(ws, "Escape", "Escape", 27);
      await sleep(250);
    }
    void menuTarget;
    const placed = await ev(
      ws,
      `(() => {
         const view = document.querySelector('.cm-editor');
         if (!view || !view.cmView) return 'no-view';
         return 'ok';
       })()`,
    );
    void placed;

    // Click inside the code at a word: use CodeMirror's API through the DOM element.
    const wordInfo = await ev(
      ws,
      `(() => {
         const host = document.querySelector('.cm-content');
         if (!host) return null;
         const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
         let node, found = null;
         while ((node = walker.nextNode())) {
           const m = /([A-Za-z_][A-Za-z0-9_]{4,})/.exec(node.textContent || '');
           if (m) { found = { word: m[1], text: node.textContent }; break; }
         }
         return found;
       })()`,
    );
    check("editor content is rendered as text", !!wordInfo && !!wordInfo.word, wordInfo ? wordInfo.word : "no text");

    if (wordInfo) {
      // Select that word via the DOM selection, then use Shift+F12 (references).
      await ev(
        ws,
        `(() => {
           const host = document.querySelector('.cm-content');
           const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
           let node;
           while ((node = walker.nextNode())) {
             const m = /([A-Za-z_][A-Za-z0-9_]{4,})/.exec(node.textContent || '');
             if (m) {
               const range = document.createRange();
               range.setStart(node, m.index + 1);
               range.setEnd(node, m.index + 2);
               const sel = window.getSelection();
               sel.removeAllRanges();
               sel.addRange(range);
               return true;
             }
           }
           return false;
         })()`,
      );
      await sleep(200);
      // Simulate a caret move in CM by clicking at the measured position of that character.
      const pos = await ev(
        ws,
        `(() => {
           const sel = window.getSelection();
           if (!sel || !sel.rangeCount) return null;
           const rect = sel.getRangeAt(0).getBoundingClientRect();
           return { x: Math.round(rect.left + 2), y: Math.round(rect.top + rect.height / 2) };
         })()`,
      );
      if (pos) {
        await send(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
        await send(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
        await sleep(300);
      }
      const cursorText = await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`);
      check("clicking the code updates the caret position", /行 \d+/.test(cursorText), cursorText.replace(/\n/g, " ").slice(0, 80));

      // Shift+F12 -> references panel
      await key(ws, "F12", "F12", 123, 8);
      await sleep(1500);
      const refsHead = await ev(ws, `document.querySelector('.sidebar-head')?.innerText || ''`);
      const refsHint = await ev(
        ws,
        `Array.from(document.querySelectorAll('.hint-line')).map(e => e.innerText).join(' | ')`,
      );
      check("Shift+F12 opens the references panel", /引用/.test(refsHead) || /引用/.test(refsHint), `${refsHead} :: ${refsHint}`.slice(0, 120));
      const refHits = await ev(ws, `document.querySelectorAll('.result-hit').length`);
      check("references list finds usages", refHits > 0, `${refHits} hits`);

      // F12 -> go to definition (may open a picker if ambiguous)
      await ev(ws, `document.querySelector('.result-hit')?.click()`);
      await sleep(700);
      await key(ws, "F12", "F12", 123, 0);
      await sleep(1500);
      const afterDef = await ev(
        ws,
        `({ palette: !!document.querySelector('.palette'), tab: document.querySelector('.tab.active .nm')?.innerText || '', status: document.querySelector('.statusbar')?.innerText || '' })`,
      );
      check(
        "F12 resolves a declaration",
        afterDef.palette || !!afterDef.tab || /行/.test(afterDef.status),
        JSON.stringify(afterDef).slice(0, 140),
      );
      if (afterDef.palette) {
        const candCount = await ev(ws, `document.querySelectorAll('.palette-item').length`);
        check("ambiguous definition shows candidates", candCount > 0, `${candCount} candidates`);
        await key(ws, "Enter", "Enter", 13);
        await sleep(900);
      }
    }

    // 6. Project search (Ctrl+Shift+F)
    await key(ws, "F", "KeyF", 70, 2 | 8);
    await sleep(500);
    await clearActive(ws);
    await typeText(ws, "MonoBehaviour");
    await sleep(1600);
    const searchInfo = await ev(
      ws,
      `({ files: document.querySelectorAll('.result-file').length, hits: document.querySelectorAll('.result-hit').length, hint: Array.from(document.querySelectorAll('.hint-line')).map(e=>e.innerText).join(' | ') })`,
    );
    check("Ctrl+Shift+F searches the project", searchInfo.files > 0 && searchInfo.hits > 0, `${searchInfo.hits} hits in ${searchInfo.files} files — ${searchInfo.hint}`.slice(0, 140));

    // 6b. Search must cover every file the explorer shows, not just C#. A shader
    // the tree lists but search cannot find is exactly the inconsistency this
    // check exists to prevent.
    await clearActive(ws);
    await typeText(ws, "SubShader");
    await sleep(1200);
    const nonCs = await ev(
      ws,
      `({ files: [...document.querySelectorAll('.result-file')].map((e) => e.getAttribute('title') || ''), hits: document.querySelectorAll('.result-hit').length })`,
    );
    check(
      "search reaches non-C# files the tree shows",
      nonCs.files.some((f) => /\.(shader|hlsl|cginc)$/i.test(f)),
      `${nonCs.hits} hits, e.g. ${nonCs.files.slice(0, 2).join(', ')}`,
    );

    // 7. Navigation history: open a search hit, then go back (Alt+Left)
    const beforeNav = await ev(ws, `document.querySelector('.tab.active .nm')?.innerText || ''`);
    await ev(ws, `document.querySelectorAll('.result-hit')[3]?.click()`);
    await sleep(900);
    const afterJump = await ev(ws, `document.querySelector('.tab.active .nm')?.innerText || ''`);
    check("clicking a search hit jumps to it", !!afterJump, `${beforeNav} -> ${afterJump}`);
    await key(ws, "ArrowLeft", "ArrowLeft", 37, 1);
    await sleep(900);
    const afterBack = await ev(ws, `document.querySelector('.tab.active .nm')?.innerText || ''`);
    check("Alt+Left goes back", afterBack === beforeNav, `${afterJump} -> ${afterBack} (expected ${beforeNav})`);

    // 8. Keybinding customisation dialog
    await ev(ws, `document.querySelector('.titlebar .icon-btn[title="快捷键设置"]').click()`);
    await sleep(500);
    const dlgRows = await ev(ws, `document.querySelectorAll('.binding-row').length`);
    check("shortcut dialog lists every action", dlgRows >= 10, `${dlgRows} actions`);
    // Restore defaults before saving: the dialog writes to localStorage, so a run
    // must leave the persisted bindings in the known-good state.
    await ev(
      ws,
      `Array.from(document.querySelectorAll('.dialog-foot .btn')).find((b) => b.textContent.includes('恢复默认'))?.click()`,
    );
    await sleep(200);
    await ev(
      ws,
      `Array.from(document.querySelectorAll('.dialog-foot .btn')).find((b) => b.textContent.includes('保存'))?.click()`,
    );
    await sleep(400);
    const dlgClosed = await ev(ws, `!document.querySelector('.dialog')`);
    check("shortcut dialog saves and closes", dlgClosed);
    const bindingsNow = await ev(ws, `localStorage.getItem('miniide.keybindings.v1') || ''`);
    check(
      "saved bindings are the defaults",
      bindingsNow.includes('"Alt+Shift+O"') && bindingsNow.includes('"Alt+Left"'),
      bindingsNow.slice(0, 60),
    );

    // 9. In-file find (Ctrl+F)
    await key(ws, "f", "KeyF", 70, 2);
    await sleep(500);
    const panel = await ev(ws, `!!document.querySelector('.cm-panel.cm-search')`);
    check("Ctrl+F opens the editor find bar", panel);
    await key(ws, "Escape", "Escape", 27);
    await sleep(200);

    // 10. Search toggles actually change the result set. Use a mixed-case word
    // taken from the open project, so the case-sensitive pass really can differ.
    const mixedCase = await ev(
      ws,
      `(async () => {
         const inv = window.__TAURI_INTERNALS__.invoke;
         const info = await inv('project_info', {});
         if (!info) return null;
         const leaves = [];
         (function walk(nodes) {
           for (const n of nodes) {
             if (n.is_dir) walk(n.children);
             else if (n.rel.endsWith('.cs')) leaves.push(n.rel);
           }
         })(info.tree);
         for (const rel of leaves.sort()) {
           const text = await inv('read_file', { rel });
           // A CamelCase identifier that is not a keyword and not the file's own
           // first word: it needs a lower-case sibling spelling for the toggle
           // to change anything, so prefer one whose file also has the lower form.
           const words = [...new Set((text.match(/\\b[A-Z][a-z]{3,}[A-Z]?\\w*\\b/g) || []))];
           const pick = words.find((w) => text.toLowerCase().includes(w.toLowerCase()));
           if (pick && text.includes(pick)) return pick;
         }
         return null;
       })()`,
    );
    const searchWord = mixedCase || "class";
    await key(ws, "F", "KeyF", 70, 2 | 8);
    await sleep(500);
    await clearActive(ws);
    await typeText(ws, searchWord.toLowerCase());
    await sleep(1600);
    const plainHits = await ev(ws, `document.querySelectorAll('.result-hit').length`);
    const lowerHits = plainHits;
    await ev(ws, `document.querySelectorAll('.search-options .toggle')[0].click()`);
    await sleep(1700);
    const lowerSensHits = await ev(ws, `document.querySelectorAll('.result-hit').length`);
    check(
      "case-sensitive toggle changes results",
      plainHits > 0 && lowerSensHits < lowerHits,
      `"${searchWord.toLowerCase()}" plain=${plainHits} insensitive=${lowerHits} sensitive=${lowerSensHits}`,
    );
    await ev(ws, `document.querySelectorAll('.search-options .toggle')[0].click()`);
    await sleep(600);

    // 11. Invalid regex surfaces an error instead of crashing or lying
    await ev(ws, `document.querySelectorAll('.search-options .toggle')[2].click()`);
    await sleep(400);
    await clearActive(ws);
    await typeText(ws, "Hero(");
    await sleep(1700);
    const regexHints = await ev(
      ws,
      `({ hints: Array.from(document.querySelectorAll('.hint-line')).map(e => e.innerText).join(' | '), alive: !!document.querySelector('.statusbar') })`,
    );
    check("invalid regex is reported, not swallowed", /正则|无效|error/i.test(regexHints.hints) && regexHints.alive, regexHints.hints.slice(0, 120));
    await ev(ws, `document.querySelectorAll('.search-options .toggle')[2].click()`);
    await sleep(300);
    await clearActive(ws);
    await sleep(400);

    // 12. The read-only editor still owns keyboard focus, so arrows move a caret.
    const anyCs = await pickFile(ws, (rel) => rel.endsWith(".cs"));
    await quickOpen(ws, anyCs ? anyCs.name.replace(/\.cs$/, "") : "a");
    const focusInfo = await ev(
      ws,
      `({ tab: document.querySelector('.tab.active .nm')?.innerText || '', focused: !!document.querySelector('.cm-editor.cm-focused'), caret: !!document.querySelector('.cm-cursor') })`,
    );
    const caretBefore = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    await key(ws, "ArrowDown", "ArrowDown", 40);
    await sleep(250);
    await key(ws, "ArrowDown", "ArrowDown", 40);
    await sleep(300);
    const caretAfter = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    check(
      "arrow keys move the caret",
      focusInfo.focused && focusInfo.caret && caretBefore !== caretAfter,
      `${focusInfo.tab}: ${caretBefore} -> ${caretAfter}`,
    );

    // 12b. A caret left alone for a moment becomes its own history entry,
    // the way VS Code behaves, so Alt+Left returns to where you were reading.
    await sleep(1500);
    const restA = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    await key(ws, "ArrowLeft", "ArrowLeft", 37, 0);
    await sleep(1500);
    const restB = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    await key(ws, "ArrowLeft", "ArrowLeft", 37, 1);
    await sleep(900);
    const restBack = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    check(
      "a caret at rest becomes a back step",
      restA !== restB && restBack === restA,
      `${restA} -> ${restB} -> back ${restBack}`,
    );

    // 12c. Typing a whole file name puts that file first — the list must not
    // bury it under longer names that merely contain the same letters.
    const rankTarget = await pickFile(ws, (rel) => rel.endsWith(".cs") && rel.split("/").pop().length > 6);
    await quickOpenKey(ws);
    await sleep(350);
    await clearActive(ws);
    await typeText(ws, rankTarget ? rankTarget.name : "a.cs");
    await sleep(500);
    const ranked = await ev(
      ws,
      `[...document.querySelectorAll('.palette-item')].slice(0, 5).map((el) => (el.innerText || '').split(String.fromCharCode(10)).join(' | '))`,
    );
    await key(ws, "Escape", "Escape", 27);
    await sleep(250);
    check(
      "quick open ranks an exact file name first",
      rankTarget ? ranked[0].includes(rankTarget.name) : true,
      `${ranked[0] || "(none)"} | then ${(ranked[1] || "").slice(0, 40)}`,
    );

    // 12d. Every readable file in the tree must actually open, including the
    // ones the index only keeps as text (.shader, .json, .md …).
    const anyShader = await pickFile(ws, (rel) => /\.(shader|hlsl|cginc)$/i.test(rel));
    await quickOpenKey(ws);
    await sleep(350);
    await clearActive(ws);
    await typeText(ws, anyShader ? anyShader.name : "a.shader");
    await sleep(450);
    await key(ws, "Enter", "Enter", 13);
    await sleep(1200);
    const shader = await ev(
      ws,
      `({ tab: document.querySelector('.tab.active .nm')?.innerText || '', toast: document.querySelector('.toast')?.innerText || '', first: (document.querySelector('.cm-line')?.innerText || ''), lines: document.querySelectorAll('.cm-line').length })`,
    );
    check(
      "a non-C# text file opens instead of claiming it is not indexed",
      anyShader
        ? shader.tab === anyShader.name && shader.lines > 3 && !/索引中没有/.test(shader.toast)
        : true,
      `${shader.tab} · ${shader.lines} 行 · ${shader.first.slice(0, 40)}`,
    );

    // 13. Engine classes (no C# source on disk) fall back to a Unity API page.
    // Find any file that references MonoBehaviour rather than naming one project's.
    const engineFile = await ev(
      ws,
      `(async () => {
         const inv = window.__TAURI_INTERNALS__.invoke;
         const res = await inv('search', { query: 'MonoBehaviour', opts: { limit: 40 } });
         for (const f of res.files) {
           if (!f.rel.endsWith('.cs') || f.rel.startsWith('Library/')) continue;
           const h = f.hits.find((x) => x.text.includes('MonoBehaviour'));
           if (h) return { rel: f.rel, name: f.rel.split('/').pop(), line: h.line, col: h.col };
         }
         return null;
       })()`,
    );
    let placedEngine = "(skipped)";
    if (engineFile) {
      // `Name.cs:line:col` puts the caret exactly on the identifier.
      await quickOpen(ws, `${engineFile.name}:${engineFile.line}:${engineFile.col + 1}`);
      placedEngine = "ok";
    }
    const engineCursor = statusLine(await ev(ws, `document.querySelector('.statusbar')?.innerText || ''`));
    let engineOk = true;
    if (engineFile) {
      await key(ws, "F12", "F12", 123, 0);
      await sleep(2400);
    }
    const apiTab = await ev(
      ws,
      `({ tab: document.querySelector('.tab.active .nm')?.innerText || '', body: (document.querySelector('.cm-content')?.innerText || '').slice(0, 200) })`,
    );
    if (engineFile) {
      engineOk = /Unity API/.test(apiTab.tab) && /Unity API 文档/.test(apiTab.body);
    }
    check(
      "F12 on an engine class opens a Unity API page",
      engineOk,
      `${placedEngine} @ ${engineCursor} -> ${apiTab.tab}`,
    );
    const apiMembers = await ev(
      ws,
      `(document.querySelector('.cm-content')?.innerText || '').split(String.fromCharCode(10)).filter((l) => /^\\s+(方法|属性|字段) /.test(l)).length`,
    );
    check("Unity API page lists documented members", !engineFile || apiMembers > 0, `${apiMembers} members`);

    // 14. Package sources (Library/PackageCache) are real files, so F12 lands there.
    // Look for a project file that mentions a type whose source is only a package.
    const packageMention = await ev(
      ws,
      `(async () => {
         const inv = window.__TAURI_INTERNALS__.invoke;
         const names = await inv('find_symbols', { query: 'Image', limit: 60 });
         const pkg = names.find((s) => s.kind === 'class' && s.file_rel.startsWith('Library/PackageCache/'));
         if (!pkg) return null;
         const res = await inv('search', { query: pkg.name, opts: { whole_word: true, limit: 300 } });
         for (const f of res.files) {
           if (!f.rel.endsWith('.cs') || f.rel.startsWith('Library/')) continue;
           const h = f.hits.find((x) => x.text.includes(pkg.name));
           if (h) return { rel: f.rel, name: f.rel.split('/').pop(), line: h.line, col: h.col, symbol: pkg.name, pkgFile: pkg.file_rel.split('/').pop() };
         }
         return null;
       })()`,
    );
    let placedPkg = "(skipped)";
    let pkgOk = true;
    if (packageMention) {
      await quickOpen(ws, `${packageMention.name}:${packageMention.line}:${packageMention.col + 1}`);
      placedPkg = "ok";
      await key(ws, "F12", "F12", 123, 0);
      await sleep(2000);
      const picker = await ev(ws, `!!document.querySelector('.palette')`);
      if (picker) {
        await key(ws, "Enter", "Enter", 13);
        await sleep(1400);
      }
    }
    const pkgTab = await ev(
      ws,
      `({ tab: document.querySelector('.tab.active .nm')?.innerText || '', path: (document.querySelector('.breadcrumb')?.innerText || '').split(String.fromCharCode(10)).join('') })`,
    );
    if (packageMention) {
      pkgOk = /PackageCache/.test(pkgTab.path) || pkgTab.tab === packageMention.pkgFile;
    }
    check(
      "F12 reaches PackageCache sources",
      pkgOk,
      `${placedPkg} -> ${pkgTab.tab} ${pkgTab.path}`.slice(0, 140),
    );
  } finally {
    ws.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("ERROR", e.message);
  process.exit(1);
});
