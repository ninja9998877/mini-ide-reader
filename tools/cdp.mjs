#!/usr/bin/env node
/**
 * Drive the running MiniIDE window through the WebView2 DevTools protocol.
 *
 * Usage:
 *   node tools/cdp.mjs shot out.png
 *   node tools/cdp.mjs eval "document.title"
 *   node tools/cdp.mjs click "selector"
 *   node tools/cdp.mjs text
 */
import fs from "node:fs";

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
    ws.onerror = (e) => reject(new Error("ws error: " + e.message));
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
        if (data.error) reject(new Error(JSON.stringify(data.error)));
        else resolve(data.result);
      }
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(ws, expression) {
  const r = await send(ws, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || "eval failed");
  }
  return r.result.value;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const url = await target();
  const ws = await connect(url);
  await send(ws, "Runtime.enable");
  await send(ws, "Page.enable");

  try {
    switch (cmd) {
      case "shot": {
        const out = args[0] || "shot.png";
        const { data } = await send(ws, "Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        fs.writeFileSync(out, Buffer.from(data, "base64"));
        console.log("saved", out);
        break;
      }
      case "eval": {
        const value = await evaluate(ws, args.join(" "));
        console.log(JSON.stringify(value, null, 2));
        break;
      }
      case "click": {
        const sel = args[0];
        const value = await evaluate(
          ws,
          `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "NOT_FOUND"; el.click(); return "clicked"; })()`,
        );
        console.log(value);
        break;
      }
      case "key": {
        // args: modifier list + key, e.g. "Mod+Shift+F"
        const combo = args[0];
        const parts = combo.split("+");
        const key = parts.pop();
        const mods = { ctrl: false, shift: false, alt: false, meta: false };
        for (const p of parts) {
          const l = p.toLowerCase();
          if (l === "mod") (process.platform === "darwin" ? (mods.meta = true) : (mods.ctrl = true));
          else if (l === "ctrl") mods.ctrl = true;
          else if (l === "shift") mods.shift = true;
          else if (l === "alt") mods.alt = true;
        }
        const codeMap = {
          F12: ["F12", "F12", 123],
          F2: ["F2", "F2", 113],
          Enter: ["Enter", "Enter", 13],
          Escape: ["Escape", "Escape", 27],
          ArrowDown: ["ArrowDown", "ArrowDown", 40],
          ArrowUp: ["ArrowUp", "ArrowUp", 38],
          ArrowLeft: ["ArrowLeft", "ArrowLeft", 37],
          ArrowRight: ["ArrowRight", "ArrowRight", 39],
          Left: ["Left", "ArrowLeft", 37],
          Right: ["Right", "ArrowRight", 39],
          Up: ["Up", "ArrowUp", 38],
          Down: ["Down", "ArrowDown", 40],
          Home: ["Home", "Home", 36],
          End: ["End", "End", 35],
          PageDown: ["PageDown", "PageDown", 34],
          PageUp: ["PageUp", "PageUp", 33],
          Tab: ["Tab", "Tab", 9],
          Backspace: ["Backspace", "Backspace", 8],
        };
        // `key` is what the page sees in KeyboardEvent.key ("ArrowLeft"), `code`
        // is the physical key name ("ArrowLeft" / "KeyP").
        const [keyName, code, vk] = codeMap[key] || [key, `Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
        const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
        await send(ws, "Input.dispatchKeyEvent", {
          type: "keyDown",
          modifiers,
          key: keyName,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
        await send(ws, "Input.dispatchKeyEvent", {
          type: "keyUp",
          modifiers,
          key: keyName,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
        console.log("key", combo);
        break;
      }
      case "type": {
        const text = args.join(" ");
        // React controlled inputs need the native setter, otherwise onChange never fires.
        const value = await evaluate(
          ws,
          `(() => {
             const el = document.activeElement;
             if (!el) return 'no-element';
             const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
             const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
             if (!setter) return 'not-an-input';
             setter.call(el, ${JSON.stringify(text)});
             el.dispatchEvent(new Event('input', { bubbles: true }));
             return el.value;
           })()`,
        );
        console.log("typed", JSON.stringify(value));
        break;
      }
      case "text":
        console.log(await evaluate(ws, "document.body.innerText"));
        break;
      default:
        console.log("unknown command");
    }
  } finally {
    ws.close();
  }
}

main().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
