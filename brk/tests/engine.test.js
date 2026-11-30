// engine.test.js — tests for brk/engine.js (SPEC.md "Tests").
// Node's built-in test runner, no packages:   node --test brk/tests/engine.test.js
// The cross-check against Python reads reference_values.json; regenerate it with
//   python brk/tests/reference.py
// whenever kish-data.js or reference.py changes (the test refuses stale values).
// Needs Node 18+ for node:test.
//
// KEY LIBRARIES, FUNCTIONS & PATTERNS
//   node:test, node:assert   Node's built-in test runner and assertions; nothing to install.
//   bruteForce()             sums 3,000 years explicitly, an independent check on the closed forms.
//   reference_values.json    output of tests/reference.py, the independent Python implementation.

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const E = require("../engine.js");
const D = require("../kish-data.js");

const SOURCE_SHA256 = "5de8e5513a5d3d138d9cda265cc388cc47b7796710da774b8464cf59d6092c3e";

const scenarios = D.KISH_SCENARIOS_RAW.map(E.parseScenario);
const sets = D.KISH_ASSUMPTIONS_RAW.map(E.parseAssumptionSet);
const byLabel = (label) => scenarios.find((s) => s.label === label);
const byKey = (key) => sets.find((a) => a.key === key);

function near(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: got ${actual}, expected ${expected} ±${tol}`);
}

function inputErrorOf(fn) {
  try { fn(); } catch (e) { return e.kind === "input" ? e : null; }
  return null;
}

// ---- The engine version names the code that produced a result -----------------------------
// Each ENGINE_VERSION is pinned to the SHA-256 of engine.js (line endings normalized). Editing
// engine.js without bumping the version, and adding the new pin here, fails this test.
const VERSION_PINS = {
  "1.1.0 (2026-11-29)": "5ac0663ea6917c6ad2ea0cc7e995cb57217f4978cf23d6cec650cb26b6d43416"
};

test("engine.js content matches the hash pinned for its version", () => {
  const text = fs.readFileSync(path.join(__dirname, "..", "engine.js"), "utf8").replace(/\r\n/g, "\n");
  const sha = crypto.createHash("sha256").update(text, "utf8").digest("hex");
  assert.ok(E.ENGINE_VERSION in VERSION_PINS, `no pin for engine version ${E.ENGINE_VERSION}`);
  assert.strictEqual(sha, VERSION_PINS[E.ENGINE_VERSION],
    `engine.js changed without a version bump (sha ${sha}); bump ENGINE_VERSION and pin the new hash`);
});

// ---- 0. The data is Kish's, unchanged ------------------------------------------------------

test("data strings hash to the value computed on the archived page", () => {
  const joined = D.KISH_ASSUMPTIONS_RAW.join("\n") + "\n" + D.KISH_SCENARIOS_RAW.join("\n");
  const sha = crypto.createHash("sha256").update(joined, "utf8").digest("hex");
  assert.strictEqual(sha, SOURCE_SHA256);
  assert.strictEqual(scenarios.length, 34);
  assert.strictEqual(sets.length, 5);
});

test("scenario rows parse, with N/A only in early equity earnings", () => {
  assert.strictEqual(byLabel("12/31/88").equityEarnings, null);
  assert.strictEqual(byLabel("12/31/89").equityEarnings, 262);
  assert.strictEqual(byLabel("12/31/13").floatGRN, 20013);
  assert.strictEqual(byLabel("Current").date, null);
});

test("B-share divisor: 30 before the 2010-01-21 split, 1500 from then on", () => {
  assert.strictEqual(byLabel("12/31/09").bDivisor, 30);
  assert.strictEqual(byLabel("12/31/10").bDivisor, 1500);
  assert.strictEqual(byLabel("Current").bDivisor, 1500);
  assert.strictEqual(byLabel("12/31/81").bDivisor, 30);
});

// ---- 1. Kish's own DCF examples -------------------------------------------------------------

test("Kish's DCF-page examples: 1000 at 10% -> 10,000; growing 5% -> 21,000", () => {
  near(E.presentValue(1000, 10, { kind: "simple", g: 0 }), 10000, 1e-6, "no growth");
  near(E.presentValue(1000, 10, { kind: "simple", g: 5 }), 21000, 1e-6, "5% growth");
});

// ---- 2. Closed forms against brute-force sums ----------------------------------------------

function bruteForce(c0, kPct, stages, tgPct, horizon) {
  const k = kPct / 100;
  let cash = c0, t = 0, total = 0;
  for (const st of stages) {
    for (let i = 0; i < st.years; i++) {
      t += 1;
      cash *= 1 + st.g / 100;
      total += (st.payout / 100) * cash / Math.pow(1 + k, t);
    }
  }
  while (t < horizon) {
    t += 1;
    cash *= 1 + tgPct / 100;
    total += cash / Math.pow(1 + k, t);
  }
  return total;
}

test("simple growth matches a 3,000-year sum", () => {
  for (const [k, g] of [[7, 0], [7, 3], [11, 5], [8.5, -2]]) {
    const closed = E.presentValue(100, k, { kind: "simple", g });
    const brute = bruteForce(100, k, [], g, 3000);
    near(closed / brute, 1, 1e-4, `k=${k} g=${g}`);
  }
});

test("multistage (with and without payout %) matches a 3,000-year sum", () => {
  const cases = [
    { k: 7, spec: "3|10:2.0" },
    { k: 7, spec: "15|5:10|7:5" },
    { k: 9, spec: "15|5%50:4" },
    { k: 7, spec: "12|3%80:6|4%60:2" },
    { k: 7, spec: "-3|5:1" }
  ];
  for (const { k, spec } of cases) {
    const gr = E.parseGrowth(spec, {});
    const closed = E.presentValue(100, k, gr);
    const brute = bruteForce(100, k, gr.stages, gr.tg, 3000);
    near(closed / brute, 1, 1e-4, spec);
  }
});

// ---- 3. Parser cases -----------------------------------------------------------------------

test("discount-rate tokens", () => {
  near(E.resolveRateToken("#7", 3.96).rate, 7, 1e-12, "#7 below floor");
  near(E.resolveRateToken("#7", 8).rate, 8, 1e-12, "#7 above floor");
  near(E.resolveRateToken("+2", 3.96).rate, 5.96, 1e-12, "+2");
  near(E.resolveRateToken("-1", 3.96).rate, 2.96, 1e-12, "-1");
  near(E.resolveRateToken("%50|11", 3.96).rate, 7.48, 1e-12, "%50|11");
  near(E.resolveRateToken("", 3.96).rate, 3.96, 1e-12, "blank");
  near(E.resolveRateToken(" ", 3.96).rate, 3.96, 1e-12, "single space");
  near(E.resolveRateToken("0", 3.96).rate, 3.96, 1e-12, "zero");
  near(E.resolveRateToken("9", 3.96).rate, 9, 1e-12, "fixed");
});

test("five-part discount specification (Cost of Capital preset)", () => {
  const r = E.resolveDiscount("11:11:%50|11:%50|11:%50|11", 3.96).map((x) => x.rate);
  assert.deepStrictEqual(r.map((x) => Math.round(x * 1e9) / 1e9), [11, 11, 7.48, 7.48, 7.48]);
  assert.strictEqual(E.resolveDiscount("#7", 3.96).length, 5);
});

test("growth specifications", () => {
  assert.deepStrictEqual(E.parseGrowth("x12", {}), { kind: "multiple", multiple: 12, tax: false });
  assert.deepStrictEqual(E.parseGrowth("!x10", { allowTax: true }), { kind: "multiple", multiple: 10, tax: true });
  assert.deepStrictEqual(E.parseGrowth("3|10:2.0", {}),
    { kind: "multi", stages: [{ g: 3, years: 10, payout: 100 }], tg: 2, tax: false });
  assert.deepStrictEqual(E.parseGrowth("15|5:10|7:5", {}).stages.map((s) => [s.g, s.years]), [[15, 5], [10, 7]]);
  assert.strictEqual(E.parseGrowth("15|5%50:5", {}).stages[0].payout, 50);
  assert.deepStrictEqual(E.parseGrowth("-1.5", {}), { kind: "simple", g: -1.5, tax: false });
  assert.deepStrictEqual(E.parseGrowth("", {}), { kind: "simple", g: 0, tax: false });
  assert.deepStrictEqual(E.parseGrowth(" ", { blankIsMarket: true }), { kind: "market" });
  near(E.resolveFloatReturn("", 3.96).rate, 3.96, 1e-12, "float return blank");
  near(E.resolveFloatReturn("+1", 3.96).rate, 4.96, 1e-12, "float return +1");
  assert.strictEqual(E.resolveFloatReturn("#", 3.96).mode, "equity");
});

test("malformed input is rejected as an input error", () => {
  const bad = [
    () => E.resolveRateToken("abc", 4),
    () => E.resolveRateToken("#", 4),
    () => E.resolveRateToken("%150|11", 4),
    () => E.resolveRateToken("%50", 4),
    () => E.resolveDiscount("7:7:7:7", 4),
    () => E.parseGrowth("3|10", {}),
    () => E.parseGrowth("3|x:2", {}),
    () => E.parseGrowth("3|2.5:2", {}),
    () => E.parseGrowth("3:2", {}),
    () => E.parseGrowth("!3", {}),
    () => E.parseGrowth("!", { allowTax: true }),
    () => E.parseGrowth("xabc", {}),
    () => E.resolveFloatReturn("##", 4),
    () => E.resolveRateToken("%50|+2", 4),      // SPEC I3: blend parts are unsigned
    () => E.resolveRateToken("%+50|2", 4),
    () => E.parseGrowth("3|10%150:2", {}),      // SPEC I11: payout 0–100
    () => E.parseGrowth("3|10%-50:2", {})
  ];
  bad.forEach((fn, i) => assert.ok(inputErrorOf(fn), `case ${i} should be an input error`));
});

test("computeIV reports every bad box at once and returns no numbers", () => {
  const set = Object.assign({}, byKey("O"), { discount: "abc", bhrgGrowth: "!2", taxDeferral: "120" });
  const r = E.computeIV(byLabel("12/31/13"), set);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.errors.map((e) => e.field).sort(), ["bhrgGrowth", "discount", "taxDeferral"]);
  assert.strictEqual(r.iv, undefined);
});

// ---- 4. The one number Kish published ------------------------------------------------------

test("Conservative on 12/31/04 = $100,142 per A share (Kish: 'passes 100K')", () => {
  const r = E.computeIV(byLabel("12/31/04"), byKey("C"));
  assert.ok(r.ok);
  near(r.ivPerA, 100142.39, 1, "Conservative 12/31/04");
  assert.ok(r.ivPerA > 100000);
});

// ---- 5. JavaScript against the independent Python implementation -------------------------

test("all 5 presets x 34 rows agree with reference.py to within $1 per A share", () => {
  const ref = JSON.parse(fs.readFileSync(path.join(__dirname, "reference_values.json"), "utf8"));
  assert.strictEqual(ref.data_sha256, SOURCE_SHA256, "reference_values.json is stale for the data; rerun reference.py");
  const scriptText = fs.readFileSync(path.join(__dirname, "reference.py"), "utf8").replace(/\r\n/g, "\n");
  const scriptSha = crypto.createHash("sha256").update(scriptText, "utf8").digest("hex");
  assert.strictEqual(ref.script_sha256, scriptSha, "reference_values.json is stale for reference.py; rerun it");
  let compared = 0;
  for (const set of sets) {
    for (const sc of scenarios) {
      const r = E.computeIV(sc, set);
      const p = ref.values[set.key][sc.label];
      assert.ok(r.ok, `${set.key} ${sc.label} should parse`);
      if (p.undefined) {
        assert.strictEqual(r.ivPerA, null, `${set.key} ${sc.label}: Python says undefined (${p.undefined})`);
      } else {
        near(r.ivPerA, p.ivPerA, 1, `${set.key} ${sc.label} IV per A`);
        near(r.ivPerB, p.ivPerB, 0.01, `${set.key} ${sc.label} IV per B`);
        near(r.iv, p.iv, 1, `${set.key} ${sc.label} IV total ($M)`);
      }
      compared += 1;
    }
  }
  assert.strictEqual(compared, 170);
});

// ---- 6. Undefined cases --------------------------------------------------------------------

test("growth at or above the discount rate is undefined, not clipped", () => {
  const set = Object.assign({}, byKey("C"), { subGrowth: "8" });   // k = 7 (floor)
  const r = E.computeIV(byLabel("12/31/13"), set);
  assert.ok(r.ok);
  assert.strictEqual(r.components.subsidiaries.value, null);
  assert.match(r.components.subsidiaries.reason, /not below the discount rate/);
  assert.strictEqual(r.iv, null);
  assert.strictEqual(r.ivPerA, null);
  assert.ok(r.reasons[0].startsWith("Operating subsidiaries: "), "reasons name their piece");
});

test("growth equal to a computed discount rate is undefined despite floating point (SPEC I7)", () => {
  // Treasury 3.37 + 0.16 is 3.5300000000000002 in raw floating point.
  const r1 = E.computeIV(byLabel("Current"), Object.assign({}, byKey("C"), { discount: "+0.16", subGrowth: "3.53" }));
  assert.strictEqual(r1.components.subsidiaries.value, null);
  assert.strictEqual(r1.ivPerA, null);
  // The same for a blend: 50% of 11 + 50% of 3.96 = 7.48.
  const r2 = E.computeIV(byLabel("12/31/13"), Object.assign({}, byKey("C"), { discount: "%50|11", subGrowth: "7.48" }));
  assert.strictEqual(r2.components.subsidiaries.value, null);
});

test("a zero or negative discount rate is allowed while growth is below it (SPEC I8)", () => {
  // 12/31/13: Treasury 3.96 - 4 = -0.04%; growth -5% everywhere.
  const set = Object.assign({}, byKey("C"), { discount: "-4", subGrowth: "-5", bhrgGrowth: "-5", geicoGrowth: "-5", grnGrowth: "-5" });
  const sc = byLabel("12/31/13");
  const r = E.computeIV(sc, set);
  assert.ok(r.ok && r.ivPerA !== null && isFinite(r.ivPerA));
  near(r.components.subsidiaries.value, sc.subsidiaryEarnings * 0.95 / (-0.0004 + 0.05), 1e-6, "closed form at k < 0");
  // At or below -100% there is no discounting to do.
  const r2 = E.computeIV(sc, Object.assign({}, byKey("C"), { discount: "-110" }));
  assert.strictEqual(r2.ivPerA, null);
  assert.match(r2.reasons[0], /−100%/);
});

test("a negative value has no price/value ratio (SPEC I9)", () => {
  const r = E.computeIV(byLabel("12/31/13"), Object.assign({}, byKey("C"), { subGrowth: "!x-100" }));
  assert.ok(r.ok && r.ivPerA < 0);
  assert.strictEqual(r.pivA, null);
  assert.strictEqual(r.pivB, null);
});

test("look-through valuation of a year with no equity earnings is undefined", () => {
  const set = Object.assign({}, byKey("C"), { eqGrowth: "3" });
  const r = E.computeIV(byLabel("12/31/85"), set);
  assert.ok(r.ok);
  assert.strictEqual(r.components.investments.value, null);
  assert.strictEqual(r.ivPerA, null);
  // The same set works for a year that has the data.
  assert.ok(E.computeIV(byLabel("12/31/95"), set).ivPerA > 0);
});

test("'!' on a float pool, and a multiple with float return '#', are input errors", () => {
  const r1 = E.computeIV(byLabel("12/31/13"), Object.assign({}, byKey("O"), { geicoGrowth: "!3" }));
  assert.deepStrictEqual(r1.errors.map((e) => e.field), ["geicoGrowth"]);
  const r2 = E.computeIV(byLabel("12/31/13"), Object.assign({}, byKey("C"), { grnGrowth: "x10" }));
  assert.deepStrictEqual(r2.errors.map((e) => e.field), ["grnGrowth"]);
});

test("Intrinsimeter skips Current and undefined rows", () => {
  const h = E.historicalPIV(scenarios, byKey("C"));
  assert.strictEqual(h.points.length, 33);
  assert.ok(h.min <= h.mean && h.mean <= h.max);
  const lookThrough = Object.assign({}, byKey("C"), { eqGrowth: "3" });
  assert.strictEqual(E.historicalPIV(scenarios, lookThrough).points.length, 25);   // 1989–2013
});
