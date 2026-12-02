/**
 * Regenerate docs/*.png against examples/SampleGame.
 *
 * Deliberately captures only the checked-in sample project: screenshots of a
 * real project leak whatever the developer happens to be working on.
 */
const PORT = process.env.CDP_PORT || 9222;
const OUT = "docs";

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("ws")); });

let id = 0;
const send = (m, p = {}) =>
  new Promise((res, rej) => {
    const my = ++id;
    const on = (e) => {
      const d = JSON.parse(e.data);
      if (d.id === my) { ws.removeEventListener("message", on); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); }
    };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id: my, method: m, params: p }));
  });
const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "eval");
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (k, c, v, m = 0) => {
  for (const t of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", { type: t, modifiers: m, key: k, code: c, windowsVirtualKeyCode: v, nativeVirtualKeyCode: v });
};
const typeText = async (text) => {
  for (const ch of text) { await send("Input.dispatchKeyEvent", { type: "char", text: ch }); await sleep(8); }
};
const setInput = (sel, value) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return 'no-input';
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value;
  })()`);
const clickSel = (sel) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return 'missing';
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    for (const t of ['mousedown','mouseup','click'])
      document.elementFromPoint(x, y)?.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: x, clientY: y, detail: 1 }));
    return 'ok';
  })()`);
const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const fs = await import("node:fs/promises");
  await fs.writeFile(`${OUT}/${name}`, Buffer.from(data, "base64"));
  console.log("shot", name);
};

/** Jump the caret to an exact token using `Name.cs:line:col` in quick open. */
async function caretOn(fileName, token) {
  const target = await ev(`(async () => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const res = await inv('search', { query: ${JSON.stringify(token)}, opts: { whole_word: true, limit: 200 } });
    const f = res.files.find((x) => x.rel.endsWith(${JSON.stringify("/" + fileName)}));
    if (!f) return null;
    const h = f.hits.find((x) => x.text.includes(${JSON.stringify(token)})) || f.hits[0];
    return h ? { line: h.line, col: h.col } : null;
  })()`);
  if (!target) throw new Error(`no hit for ${token} in ${fileName}`);
  await key("O", "KeyO", 79, 1 | 8); // quick open
  await sleep(320);
  await ev(`(() => { const el = document.querySelector('.palette input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, ''); el.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await typeText(`${fileName}:${target.line}:${target.col}`);
  await sleep(500);
  await key("Enter", "Enter", 13);
  await sleep(1400);
  return target;
}

await send("Page.enable");
await send("Runtime.enable");

// The window is 1440x900 in tauri.conf.json; pin the viewport so the images are
// stable regardless of DPI scaling on the machine that captures them.
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(400);
console.log("viewport:", await ev(`window.innerWidth + 'x' + window.innerHeight`));

// ---- 01 welcome: no tabs, explorer view -------------------------------------
// The welcome page lists recently opened projects, which on a developer's own
// machine is a list of their private repositories. Seed it with the sample only.
const sampleRoot = await ev(`(async () => {
  const info = await window.__TAURI_INTERNALS__.invoke('project_info', {});
  return info ? info.root : null;
})()`);
if (sampleRoot) {
  await ev(`localStorage.setItem('miniide.recent.v1', ${JSON.stringify(JSON.stringify([sampleRoot]))})`);
}
await send("Page.reload");
await sleep(4500);
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(600);
for (let i = 0; i < 40; i++) {
  const closed = await clickSel(".tab .close");
  if (closed === "missing") break;
  await sleep(120);
}
await clickSel('.activity button[title="资源管理器"]');
await sleep(500);
console.log("recent list:", await ev(`JSON.stringify([...document.querySelectorAll('.recent-list li')].map((e) => e.getAttribute('title')).slice(0, 4))`));
await shot("01-welcome.png");

// ---- 02 editor + outline ----------------------------------------------------
await caretOn("CombatSystem.cs", "Strike");
await sleep(300);
await shot("02-editor-outline.png");

// ---- 03 references ----------------------------------------------------------
// Reach the panel the way a reader would: right-click the identifier and pick
// it from the menu. That also documents the menu itself in the screenshot.
await caretOn("CombatSystem.cs", "Health");
await sleep(300);
const menuAt = await ev(`(() => {
  const el = [...document.querySelectorAll('.cm-line')].find((l) => (l.innerText||'').includes('public AttackResult Strike'));
  if (!el) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const i = (node.nodeValue || '').indexOf('Health');
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(node, i + 2); r.setEnd(node, i + 3);
    const rect = r.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  }
  return null;
})()`);
if (menuAt) {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: menuAt.x, y: menuAt.y, button: "right", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: menuAt.x, y: menuAt.y, button: "right", clickCount: 1 });
  await sleep(400);
  await shot("03-references.png");
  await ev(`(() => {
    const b = [...document.querySelectorAll('.ctx-item')].find((x) => (x.innerText||'').includes('查找引用'));
    if (b) b.click();
    return 1;
  })()`);
  await sleep(2200);
}
for (let i = 0; i < 30; i++) {
  const head = await ev(`(document.querySelector('.sidebar-head')?.innerText || '').split(String.fromCharCode(10))[0]`);
  if (/引用/.test(head)) break;
  await sleep(200);
}
console.log("refs header:", await ev(`(document.querySelector('.sidebar-head')?.innerText || '').split(String.fromCharCode(10)).join(' | ')`));
await shot("03b-references-panel.png");

// ---- 04 project search ------------------------------------------------------
await key("F", "KeyF", 70, 2 | 8); // Ctrl+Shift+F
await sleep(700);
await setInput("#project-search-input", "Damage");
await sleep(1600);
await shot("04-project-search.png");

// ---- 05 Unity API page ------------------------------------------------------
// Back to the explorer first: the API page is the subject here, and a stale
// search panel on the left only distracts from it.
await clickSel('.activity button[title="资源管理器"]');
await sleep(400);
await caretOn("HealthBarView.cs", "MonoBehaviour");
await sleep(300);
await key("F12", "F12", 123, 0);
await sleep(2600);
const apiState = await ev(`JSON.stringify({ tab: document.querySelector('.tab.active .nm')?.innerText || '' })`);
console.log("api page:", apiState);
await shot("05-unity-api.png");

ws.close();
