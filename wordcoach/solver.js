// solver.js — feedback patterns and the one-guess-ahead search for Word Coach (SPEC.md
// "Computation"). No page code here: this file loads in the page and the worker (as
// self.WordCoachSolver) and in Node (require).
//
// A pattern is an integer 0–242: the five tile colors read as a base-3 number, first letter
// most significant, with 0 = gray, 1 = yellow, 2 = green. 242 means all green.
//
// KEY LIBRARIES, FUNCTIONS & PATTERNS
//   (function (root) { ... })(self or this)  one file serves as a browser <script>, a worker
//                                    importScripts() target and a Node module, with no build step.
//   codesOf                          turns a word into five letter codes 0–25, so the hot loop
//                                    compares small integers instead of characters.
//   patternCodes / pattern           the color rule, including repeated letters.
//   expLeftCodes / expLeft           expected candidates left after a guess: the sum of squared
//                                    group sizes divided by the number of candidates.
//   best                             the lowest expLeft over a pool, with a small bonus for a word
//                                    that could itself be the answer.
//   gradeGuess / probeTipApplies     the coach's grade and tip rules, kept here (not in the page)
//                                    so the tests can pin their thresholds.

(function (root) {
  "use strict";

  // Bump on any change to this file; tests/solver.test.js pins each version to a hash of the
  // file, so an edit without a bump fails the tests.
  var SOLVER_VERSION = "1.0.0 (2026-12-03)";

  // Best first guesses against the full answer list, from best(ANSWERS, ...) with this file's
  // rules on 2026-12-03 (RAISE leaves 60.744 on average, ROATE 60.132). Searching all 12,953
  // allowed guesses takes seconds, so the page uses these names instead of searching; the values
  // are recomputed live with expLeft, and test 4 re-runs the search.
  var OPENER_BEST_LEGAL = "raise";
  var OPENER_BEST_PROBE = "roate";

  function codesOf(word) {
    var c = new Uint8Array(5);
    for (var i = 0; i < 5; i++) c[i] = word.charCodeAt(i) - 97;
    return c;
  }

  var unmatched = new Int8Array(26); // scratch: answer letters not yet used by a green or yellow

  // Greens first. Then, left to right, a guess letter is yellow only while the answer still has
  // an unmatched copy of it. Guess SPEED against ABIDE: the first E is yellow, the second gray.
  function patternCodes(G, A) {
    var r0 = 0, r1 = 0, r2 = 0, r3 = 0, r4 = 0;
    unmatched.fill(0);
    if (G[0] === A[0]) r0 = 2; else unmatched[A[0]]++;
    if (G[1] === A[1]) r1 = 2; else unmatched[A[1]]++;
    if (G[2] === A[2]) r2 = 2; else unmatched[A[2]]++;
    if (G[3] === A[3]) r3 = 2; else unmatched[A[3]]++;
    if (G[4] === A[4]) r4 = 2; else unmatched[A[4]]++;
    if (r0 === 0 && unmatched[G[0]] > 0) { r0 = 1; unmatched[G[0]]--; }
    if (r1 === 0 && unmatched[G[1]] > 0) { r1 = 1; unmatched[G[1]]--; }
    if (r2 === 0 && unmatched[G[2]] > 0) { r2 = 1; unmatched[G[2]]--; }
    if (r3 === 0 && unmatched[G[3]] > 0) { r3 = 1; unmatched[G[3]]--; }
    if (r4 === 0 && unmatched[G[4]] > 0) { r4 = 1; unmatched[G[4]]--; }
    return r0 * 81 + r1 * 27 + r2 * 9 + r3 * 3 + r4;
  }

  function pattern(guess, answer) {
    return patternCodes(codesOf(guess), codesOf(answer));
  }

  // Pattern integer -> [c0..c4], each 0 gray, 1 yellow, 2 green.
  function colors(p) {
    var out = [0, 0, 0, 0, 0];
    for (var i = 4; i >= 0; i--) { out[i] = p % 3; p = Math.floor(p / 3); }
    return out;
  }

  // "..Y.G" (or "XXYXG") -> pattern integer. G green, Y yellow, anything else gray.
  function parsePattern(s) {
    var p = 0;
    for (var i = 0; i < 5; i++) p = p * 3 + (s[i] === "G" ? 2 : s[i] === "Y" ? 1 : 0);
    return p;
  }

  // The candidates that would have produced pattern p for this guess.
  function filter(cands, guess, p) {
    var G = codesOf(guess);
    return cands.filter(function (a) { return patternCodes(G, codesOf(a)) === p; });
  }

  var groups = new Int32Array(243); // scratch: candidates per pattern

  // Expected number of candidates left after guessing G, with every candidate equally likely:
  // a candidate in a group of size k leaves k, so the mean is sum(k * k) / n. If the guess is
  // the answer, its group is {answer} and counts as 1 left.
  function expLeftCodes(G, candCodes) {
    var n = candCodes.length;
    groups.fill(0);
    for (var j = 0; j < n; j++) groups[patternCodes(G, candCodes[j])]++;
    var s = 0;
    for (var p = 0; p < 243; p++) s += groups[p] * groups[p];
    return s / n;
  }

  function expLeft(guess, cands) {
    return expLeftCodes(codesOf(guess), cands.map(codesOf));
  }

  // The word in pool with the lowest expLeft over cands. A word that is itself a candidate gets
  // a bonus of 0.5 / n (it might win outright). Every expLeft over the same n candidates is a
  // whole number over n, so values differ by multiples of 1 / n, and the bonus only ever breaks
  // an exact tie in the candidate's favor: any bonus strictly between 0 and 1 / n picks the same
  // words. Ties the bonus leaves (between two candidates, or between two non-candidates)
  // go to the earlier word in pool: candidate lists are alphabetical, and the probe pool
  // (WordCoachWords.ALLOWED) is the answer list, then the extra guesses, so a common word wins a
  // tie against an obscure one. Returns [word, unadjusted expLeft].
  // Credit, as a share of 1 / n, for a guess that could itself be the answer. One constant for
  // best() and gradeGuess(), so the solver's pick and the grade use the same rule.
  var CANDIDATE_CREDIT = 0.5;

  function best(cands, pool) {
    var candCodes = cands.map(codesOf);
    var isCand = new Set(cands);
    var bonus = CANDIDATE_CREDIT / cands.length;
    var bestWord = null, bestAdj = Infinity, bestRaw = Infinity;
    for (var i = 0; i < pool.length; i++) {
      var raw = expLeftCodes(codesOf(pool[i]), candCodes);
      var adj = raw - (isCand.has(pool[i]) ? bonus : 0);
      if (adj < bestAdj - 1e-9) { bestAdj = adj; bestWord = pool[i]; bestRaw = raw; }
    }
    return [bestWord, bestRaw];
  }

  // Grade thresholds: judgment values carried over from the original practice page, not derived.
  // Within 15% of the best legal word is a top pick, within 60% decent, anything worse costly.
  var TOP_PICK_RATIO = 1.15;
  var DECENT_RATIO = 1.6;
  var RATIO_FLOOR = 0.01; // keeps the ratio finite and steady when the best word leaves ~1 left

  // A guess's grade, as [css class, label]. g: { n candidates before the guess, inCands (the guess
  // could have been the answer), opener (first guess), my (its expLeft), ble (best legal's) }.
  function gradeGuess(g) {
    if (g.n === 1) return g.inCands ? ["n", "Only one left"] : ["c", "Only one word fit"];
    if (g.n === 2) return g.inCands ? ["n", "Coin flip"] : ["c", "Guess one of the two"];
    // Openers are close and tools rank them on different measures (SPEC "Computation").
    if (g.opener) return ["n", "Opener"];
    // The same credit best() gives a candidate: it might win now. Without it, a probe and a
    // candidate that split 3 words equally would both be "Top pick", though the candidate saves
    // a guess a third of the time. The best legal word is always a candidate.
    var bonus = CANDIDATE_CREDIT / g.n;
    var mine = g.my - (g.inCands ? bonus : 0);
    var bestLegal = g.ble - bonus;
    var r = (mine + RATIO_FLOOR) / (bestLegal + RATIO_FLOOR);
    if (r <= TOP_PICK_RATIO) return ["a", "Top pick"];
    if (r <= DECENT_RATIO) return ["b", "Decent"];
    return ["c", "Costly"];
  }

  // The probe tip: shown when a guess that can't be the answer beats every one that can by more
  // than 0.6 words, with 3 to 12 candidates left. Judgment values carried over from the original
  // practice page: the window is the endgame, where guessing only possible answers loses games
  // (with 2 or fewer left, guess one of them), and the margin keeps near-ties from urging a guess
  // that gives up the chance to win now. g also needs bpe, the best probe's expLeft.
  var TIP_MIN_CANDS = 3;
  var TIP_MAX_CANDS = 12;
  var TIP_MARGIN = 0.6;

  function probeTipApplies(g) {
    return g.n >= TIP_MIN_CANDS && g.n <= TIP_MAX_CANDS && g.bpe + TIP_MARGIN < g.ble;
  }

  var WordCoachSolver = {
    SOLVER_VERSION: SOLVER_VERSION,
    OPENER_BEST_LEGAL: OPENER_BEST_LEGAL,
    OPENER_BEST_PROBE: OPENER_BEST_PROBE,
    codesOf: codesOf,
    patternCodes: patternCodes,
    pattern: pattern,
    colors: colors,
    parsePattern: parsePattern,
    filter: filter,
    expLeftCodes: expLeftCodes,
    expLeft: expLeft,
    best: best,
    gradeGuess: gradeGuess,
    probeTipApplies: probeTipApplies
  };

  root.WordCoachSolver = WordCoachSolver;
  if (typeof module === "object" && module.exports) module.exports = WordCoachSolver;
})(typeof self !== "undefined" ? self : this);
