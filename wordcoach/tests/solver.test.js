// solver.test.js — tests for wordcoach/solver.js and words.js (SPEC.md "Tests").
// Node's built-in test runner, no packages:   node --test wordcoach/tests/solver.test.js
// Needs Node 18+ for node:test. Test 4 searches every allowed opener and takes about 2 seconds.
//
// KEY LIBRARIES, FUNCTIONS & PATTERNS
//   node:test, node:assert   Node's built-in test runner and assertions; nothing to install.
//   colorString()            writes a pattern as "GY..." so pattern cases read like the board.
//   referenceColors()        the color rule written a second, independent way (letter counts and
//                            string operations), checked against solver.js on random pairs.
//   after()                  the answers left after one guess and its colors.

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const S = require("../solver.js");
const W = require("../words.js");

const LIST_SHA256 = "e0928e08ab85c60082c606836ff43468dd7b8217ee66f1bfdb2e7cdbf1f90da0";

// Each SOLVER_VERSION is pinned to the SHA-256 of the solver.js that carries it. 1.0.0 was
// re-pinned during the 2026-12-03 code review, before anything was released; from the first
// release on, every change to solver.js gets a new version and a new pin, and old pins stay.
const SOLVER_PINS = {
  "1.0.0 (2026-12-03)": "c86416492467635035ef049fbeb612e524db4239b143199694178da9db4c9989",
};

const ANSWERS = W.ANSWERS;
const ALLOWED = W.ALLOWED; // the same pool, in the same order, as the page and the worker

const colorString = (p) => S.colors(p).map((c) => ".YG"[c]).join("");
const after = (cands, guess, pat) => S.filter(cands, guess, S.parsePattern(pat));

function near(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: got ${actual}, expected ${expected} ±${tol}`);
}

// ---- 1. Word lists -----------------------------------------------------------------------------

test("1. word lists: counts, form, order, disjoint, hash pin", () => {
  assert.strictEqual(W.ANSWERS.length, 2309);
  assert.strictEqual(W.EXTRA_GUESSES.length, 10644);
  for (const list of [W.ANSWERS, W.EXTRA_GUESSES]) {
    list.forEach((w, i) => {
      assert.match(w, /^[a-z]{5}$/, `bad word ${w}`);
      if (i > 0) assert.ok(list[i - 1] < w, `not sorted or duplicated at ${w}`);
    });
  }
  const answerSet = new Set(W.ANSWERS);
  assert.strictEqual(W.EXTRA_GUESSES.filter((w) => answerSet.has(w)).length, 0, "lists overlap");
  const sha = crypto.createHash("sha256").update(W.ANSWERS.join(" ") + "|" + W.EXTRA_GUESSES.join(" ")).digest("hex");
  assert.strictEqual(sha, LIST_SHA256, "word lists changed");
  // ALLOWED is the answers, then the extra guesses; that order settles probe ties (test 4b).
  assert.deepStrictEqual(W.ALLOWED, W.ANSWERS.concat(W.EXTRA_GUESSES));
});

// ---- 2. The color rule ------------------------------------------------------------------------

test("2. pattern: greens, yellows and repeated letters", () => {
  const cases = [
    ["slate", "slate", "GGGGG"],
    ["slate", "radar", "..Y.."],
    ["crane", "radar", ".YY.."], // R yellow (answer R at 1 and 5), A yellow
    ["speed", "abide", "..Y.Y"], // second E gray: ABIDE has one E
    ["eerie", "theme", "Y...G"], // THEME has two Es; the final E is green, so only one E left for a yellow
    ["geese", "eerie", ".GY.G"], // EERIE's three Es: one green at 2, one green at 5, one left for the yellow at 3
    ["llama", "skill", "YY..."], // two Ls in both, neither in place
    ["skill", "llama", "...YY"],
    ["array", "radar", "YYYG."], // A green at 4; RADAR's other A and both Rs are unmatched, so A, R, R are yellow
    ["mamma", "madam", "GGY.Y"], // M, A green; one M and one A left: the first spare M is yellow, the second gray
    ["abbey", "kebab", "YYGY."], // B green at 3; KEBAB's other B is unmatched, so the B at 2 is yellow
  ];
  for (const [g, a, want] of cases) {
    assert.strictEqual(colorString(S.pattern(g, a)), want, `${g} vs ${a}`);
  }
  assert.strictEqual(S.parsePattern("..Y.G"), 0 * 81 + 0 * 27 + 1 * 9 + 0 * 3 + 2);
  assert.strictEqual(S.parsePattern("GGGGG"), 242);
});

// For each letter, the guess earns min(copies in guess, copies in answer) colored tiles; greens
// take their share first and the rest go to that letter's leftmost non-green positions as yellows.
function referenceColors(guess, answer) {
  const out = [".", ".", ".", ".", "."];
  for (const letter of new Set(guess)) {
    const inGuess = [...guess].filter((c) => c === letter).length;
    const inAnswer = [...answer].filter((c) => c === letter).length;
    let budget = Math.min(inGuess, inAnswer);
    for (let i = 0; i < 5; i++) if (guess[i] === letter && answer[i] === letter) { out[i] = "G"; budget--; }
    for (let i = 0; i < 5 && budget > 0; i++) if (guess[i] === letter && out[i] === ".") { out[i] = "Y"; budget--; }
  }
  return out.join("");
}

test("2b. pattern agrees with an independent version on 20,000 random pairs", () => {
  let seed = 20261203; // fixed seed, so a failure reproduces
  const rand = (n) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n; }; // xorshift32
  for (let k = 0; k < 20000; k++) {
    const g = ALLOWED[rand(ALLOWED.length)], a = ANSWERS[rand(ANSWERS.length)];
    assert.strictEqual(colorString(S.pattern(g, a)), referenceColors(g, a), `${g} vs ${a}`);
  }
  // and on every pair built from the repeated-letter words above
  const tricky = ["speed", "abide", "eerie", "theme", "geese", "llama", "skill", "array", "radar", "mamma", "madam", "abbey", "kebab"];
  for (const g of tricky) for (const a of tricky) assert.strictEqual(colorString(S.pattern(g, a)), referenceColors(g, a), `${g} vs ${a}`);
});

// ---- 3. The chat's figures (transcribed from the 2026-12-03 chat, not independently sourced) ----

test("3a. SLATE with only a yellow A (the RADAR game)", () => {
  const c1 = after(ANSWERS, "slate", "..Y..");
  assert.strictEqual(c1.length, 135);
  near(S.expLeft("avoid", c1), 17.03, 0.005, "AVOID");
  near(S.expLeft("rayon", c1), 5.46, 0.005, "RAYON");
  near(S.expLeft("manor", c1), 5.59, 0.005, "MANOR (the chat said 5.5)");
  near(S.expLeft("minor", c1), 4.69, 0.005, "MINOR");
  assert.deepStrictEqual(S.best(c1, c1)[0], "rayon");
  assert.deepStrictEqual(S.best(c1, ALLOWED)[0], "minor");

  const c2 = c1.filter((a) => S.pattern("avoid", a) === S.pattern("avoid", "radar"));
  assert.strictEqual(c2.length, 12);
  near(S.expLeft("candy", c2), 3.33, 0.005, "CANDY");
  near(S.expLeft("dandy", c2), 2.33, 0.005, "DANDY");
  assert.strictEqual(S.best(c2, c2)[0], "dandy");

  const c3 = c2.filter((a) => S.pattern("candy", a) === S.pattern("candy", "radar"));
  assert.deepStrictEqual(c3, ["madam", "radar"]);
});

test("3b. SLATE with only a green E, and all gray", () => {
  const e = after(ANSWERS, "slate", "....G");
  assert.strictEqual(e.length, 106);
  near(S.expLeft("drone", e), 6.49, 0.005, "DRONE");
  near(S.expLeft("groin", e), 4.15, 0.005, "GROIN");
  assert.strictEqual(S.best(e, e)[0], "drone");
  assert.strictEqual(S.best(e, ALLOWED)[0], "groin");

  const z = after(ANSWERS, "slate", ".....");
  assert.strictEqual(z.length, 221);
  near((100 * z.length) / ANSWERS.length, 9.6, 0.05, "share of games");
  near(S.expLeft("round", z), 6.41, 0.005, "ROUND");
  assert.strictEqual(S.best(z, z)[0], "round");
});

test("3c. SLATE splits the answers into 146 patterns", () => {
  const seen = new Set(ANSWERS.map((a) => S.pattern("slate", a)));
  assert.strictEqual(seen.size, 146);
  near(S.expLeft("slate", ANSWERS), 71.282, 0.0005, "SLATE as opener");
});

// ---- 4. Opener constants -----------------------------------------------------------------------

test("4. opener constants match a full search", () => {
  const legal = S.best(ANSWERS, ANSWERS);
  const probe = S.best(ANSWERS, ALLOWED);
  assert.strictEqual(legal[0], S.OPENER_BEST_LEGAL);
  assert.strictEqual(probe[0], S.OPENER_BEST_PROBE);
  near(legal[1], 60.744, 0.0005, "RAISE");
  near(probe[1], 60.132, 0.0005, "ROATE");
  // The reported value is the raw sum of squares over 2,309, so times 2,309 it is a whole number.
  // The bonus-adjusted value (0.5 / 2,309 lower) would not be; the 0.0005 tolerance can't tell.
  for (const v of [legal[1], probe[1]]) near(v * 2309, Math.round(v * 2309), 1e-6, "whole-number sum of squares");
});

// ---- 4b. best(): the bonus, the reported value, and ties (SPEC "Computation") -----------------

test("4b. best(): bonus for a possible answer, raw value reported, ties by pool order", () => {
  // SLATE leaving AISLE, FALSE, LAPSE: FALSE and ABLED (on the answer list, but not a candidate
  // here) both split all three (1.0 left). The bonus picks FALSE, which can also win on the spot;
  // without it, ABLED would win
  // the tie by coming first alphabetically.
  const three = after(ANSWERS, "slate", "YYY.G");
  assert.deepStrictEqual(three, ["aisle", "false", "lapse"]);
  assert.strictEqual(S.expLeft("abled", three), 1);
  assert.deepStrictEqual(S.best(three, ALLOWED), ["false", 1]); // 1, not the adjusted 1 - 0.5/3
  assert.deepStrictEqual(S.best(three, three), ["false", 1]); // FALSE and LAPSE tie: first wins

  // Exact ties among candidates go to the first alphabetically: CEASE and CHASE both leave 1.333.
  const six = after(ANSWERS, "slate", "Y.G.G");
  near(S.expLeft("cease", six), S.expLeft("chase", six), 1e-12, "CEASE ties CHASE");
  assert.strictEqual(S.best(six, six)[0], "cease");

  // In the probe pool, answer-list words come before extra guesses: BEECH (an answer) and ACHAR
  // (an extra guess, alphabetically earlier) both leave 1.0, and BEECH is named.
  assert.strictEqual(S.expLeft("achar", six), 1);
  assert.deepStrictEqual(S.best(six, ALLOWED), ["beech", 1]);
});

// ---- 4c. The coach's grade and tip rules (SPEC "Computation") ---------------------------------

test("4c. gradeGuess and probeTipApplies thresholds", () => {
  const grade = (g) => S.gradeGuess(g)[1];
  assert.strictEqual(grade({ n: 1, inCands: true }), "Only one left");
  assert.strictEqual(grade({ n: 1, inCands: false }), "Only one word fit");
  assert.strictEqual(grade({ n: 2, inCands: true }), "Coin flip");
  assert.strictEqual(grade({ n: 2, inCands: false }), "Guess one of the two");
  assert.strictEqual(grade({ n: 2309, opener: true, inCands: true, my: 71.3, ble: 60.7 }), "Opener");

  // Three candidates, both guesses split them fully (1.0 left): the candidate is a top pick, the
  // probe only decent, because the candidate also wins a third of the time.
  assert.strictEqual(grade({ n: 3, inCands: true, my: 1, ble: 1 }), "Top pick");
  assert.strictEqual(grade({ n: 3, inCands: false, my: 1, ble: 1 }), "Decent");
  // The credit's size matters here, unlike in best(): with four candidates a probe that splits
  // them is a top pick under a credit of 0.5 / n (ratio 1.14), but would be decent under 1 / n (1.33).
  assert.strictEqual(grade({ n: 4, inCands: false, my: 1, ble: 1 }), "Top pick");

  // Boundaries: pick `my` so that the bonus-adjusted ratio lands just inside or outside each cut.
  const n = 100, bonus = 0.5 / n, ble = 10;
  const myFor = (r) => r * (ble - bonus + 0.01) - 0.01 + bonus; // for a guess that is a candidate
  assert.strictEqual(grade({ n, inCands: true, my: myFor(1.14), ble }), "Top pick");
  assert.strictEqual(grade({ n, inCands: true, my: myFor(1.16), ble }), "Decent");
  assert.strictEqual(grade({ n, inCands: true, my: myFor(1.59), ble }), "Decent");
  assert.strictEqual(grade({ n, inCands: true, my: myFor(1.61), ble }), "Costly");

  // The RADAR game from the chat: AVOID costly, CANDY decent.
  const c1 = after(ANSWERS, "slate", "..Y..");
  const c2 = c1.filter((a) => S.pattern("avoid", a) === S.pattern("avoid", "radar"));
  assert.strictEqual(grade({ n: 135, inCands: true, my: S.expLeft("avoid", c1), ble: S.best(c1, c1)[1] }), "Costly");
  assert.strictEqual(grade({ n: 12, inCands: true, my: S.expLeft("candy", c2), ble: S.best(c2, c2)[1] }), "Decent");

  // Probe tip: 3 to 12 candidates and a margin of more than 0.6 words.
  const tip = (n, bpe, ble) => S.probeTipApplies({ n, bpe, ble });
  assert.strictEqual(tip(12, 1.0, 1.61), true); // a margin just over 0.6 is enough
  assert.strictEqual(tip(12, 1.0, 1.6), false); // a margin of exactly 0.6 is not enough (1 + 0.6 === 1.6 in floating point)
  assert.strictEqual(tip(3, 1.0, 1.7), true);
  assert.strictEqual(tip(2, 1.0, 1.7), false);
  assert.strictEqual(tip(13, 1.0, 1.7), false);
  const probe = S.best(c2, ALLOWED);
  assert.strictEqual(tip(12, probe[1], S.best(c2, c2)[1]), true, `after AVOID, ${probe[0]} vs DANDY`);
});

// ---- 5. Version pin ----------------------------------------------------------------------------

test("5. SOLVER_VERSION is pinned to this solver.js", () => {
  // Hash the LF form: with core.autocrlf=true a Windows checkout writes CRLF, which would change the
  // bytes but not the code (same normalization as brk/tests/engine.test.js).
  const text = fs.readFileSync(path.join(__dirname, "..", "solver.js"), "utf8").replace(/\r\n/g, "\n");
  const sha = crypto.createHash("sha256").update(text, "utf8").digest("hex");
  assert.ok(S.SOLVER_VERSION in SOLVER_PINS, `no pin for version ${S.SOLVER_VERSION}`);
  assert.strictEqual(SOLVER_PINS[S.SOLVER_VERSION], sha, "solver.js changed without a SOLVER_VERSION bump: bump the version in solver.js and add a pin for it here");
});
