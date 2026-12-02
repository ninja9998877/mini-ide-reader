#!/usr/bin/env node
/**
 * Ranking fixtures for the quick-open matcher (src/lib/fuzzy.ts).
 *
 * No browser, no WebView: this guards the one rule the palette must never
 * regress — a file whose name you typed comes first, ahead of longer paths that
 * merely contain the same letters in order.
 *
 *   node --experimental-strip-types tools/rank.test.mjs
 */
import { fuzzy } from "../src/lib/fuzzy.ts";

/** Mirror of the palette's scoring, so the test measures what users see. */
function rank(items, query) {
  const needle = query.replace(/:\d+(:\d+)?$/, "");
  const scored = [];
  for (const rel of items) {
    const label = rel.split("/").pop();
    const byName = fuzzy(needle, label);
    const byPath = fuzzy(needle, rel);
    const hit = byName ?? byPath;
    if (!hit) continue;
    scored.push({ rel, score: hit.score + (byName ? 15 : 0) });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel),
  );
  return scored;
}

/**
 * A corpus shaped like a real project: one deeply-nested file per name, plus
 * package paths whose names merely share letters with the queries below.
 */
const PROJECT = [
  "Assets/Scripts/Core/GameBootstrap.cs",
  "Assets/Scripts/Core/Timer.cs",
  "Assets/Scripts/Combat/Health.cs",
  "Assets/Scripts/Combat/CombatSystem.cs",
  "Assets/Scripts/Combat/DamageCalculator.cs",
  "Assets/Scripts/UI/HealthBarView.cs",
  "Assets/Scripts/UI/HudRoot.cs",
  "Assets/Scripts/Data/Generated/Localisation/MainTemplateTable.cs",
  "Assets/Scripts/Data/Generated/Localisation/GameMainPageMessage.cs",
  "Assets/Scripts/Data/Generated/Localisation/ClubAbbreviationMessage.cs",
  "Assets/Scripts/Launcher/Main.cs",
  "Assets/Scripts/Launcher/GameMain.cs",
  "Assets/Editor/Inspectors/HealthInspector.cs",
  "Library/PackageCache/com.unity.ugui@1.0.0/Runtime/UI/Core/Image.cs",
  "Library/PackageCache/com.unity.ide.visualstudio@2.0.22/Editor/Image.cs",
  "Library/PackageCache/com.unity.visualscripting@1.9.4/Runtime/Machines/Machine.cs",
  "Library/PackageCache/com.unity.timeline@1.7.7/Editor/Actions/MarkerAction.cs",
];

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failed++;
}

/** Typing a whole file name must put that file first. */
const EXACT = [
  ["main.cs", /^Assets\/Scripts\/Launcher\/Main\.cs$/],
  ["Main.cs", /^Assets\/Scripts\/Launcher\/Main\.cs$/],
  ["Main.cs:12", /^Assets\/Scripts\/Launcher\/Main\.cs$/],
  ["gamemain", /^Assets\/Scripts\/Launcher\/GameMain\.cs$/],
  ["HealthBarView", /^Assets\/Scripts\/UI\/HealthBarView\.cs$/],
  ["damagecalculator", /DamageCalculator\.cs$/],
];
for (const [query, want] of EXACT) {
  const top = rank(PROJECT, query)[0]?.rel ?? "(none)";
  check(`rank "${query}"`, want.test(top), top);
}

/**
 * A name prefix must not lose to a scattered subsequence. `Machine.cs` can be
 * spelled out of "comba..." style letters; `CombatSystem.cs` matches its own
 * name contiguously and has to win.
 */
{
  const order = rank(PROJECT, "combat").map((r) => r.rel);
  const combat = order.findIndex((r) => /CombatSystem\.cs$/.test(r));
  const machine = order.findIndex((r) => /Machines\/Machine\.cs$/.test(r));
  check(
    "a name prefix outranks a scattered match",
    combat !== -1 && (machine === -1 || combat < machine),
    `CombatSystem #${combat + 1} vs Machine #${machine + 1}`,
  );
}

/** Ties prefer the shorter path (the same name lives in several packages). */
{
  const order = rank(PROJECT, "Image").map((r) => r.rel);
  const ugui = order.findIndex((r) => r.includes("com.unity.ugui"));
  const vs = order.findIndex((r) => r.includes("com.unity.ide.visualstudio"));
  check(
    "equal names prefer the shorter path",
    ugui !== -1 && vs !== -1 && ugui < vs,
    `ugui #${ugui + 1} vs visualstudio #${vs + 1}`,
  );
}

/** A query that matches nothing returns nothing, instead of everything. */
{
  check("unmatched query yields no results", rank(PROJECT, "zzzznope").length === 0, "");
}

console.log(failed ? `\n${failed} failed` : "\nall ranking fixtures passed");
process.exitCode = failed ? 1 : 0;
