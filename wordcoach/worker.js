// worker.js — runs Word Coach's slow search off the page's main thread (SPEC.md "Computation"),
// so the board keeps responding while the best probe is found among 12,953 allowed guesses.
// Request:  { id, cands: [answer words still possible] }
// Reply:    { id, bl, ble, bp, bpe }  the best legal word and its expected words left, then the
//           best probe (any allowed guess) and its expected words left.
//
// KEY LIBRARIES, FUNCTIONS & PATTERNS
//   Web Worker               a script the browser runs on a background thread; it shares no
//                            variables with the page and talks to it only by messages.
//   importScripts()          loads words.js and solver.js into the worker (paths are relative to
//                            this file), giving it the same lists and search as the page.
//   self.onmessage / self.postMessage   receive a request from the page / send the answer back.
//                            The id lets the page match each answer to the guess it belongs to.

importScripts("words.js", "solver.js");

var S = self.WordCoachSolver;
var ALLOWED = self.WordCoachWords.ALLOWED;

self.onmessage = function (e) {
  var cands = e.data.cands;
  var legal = S.best(cands, cands);
  var probe = S.best(cands, ALLOWED);
  self.postMessage({ id: e.data.id, bl: legal[0], ble: legal[1], bp: probe[0], bpe: probe[1] });
};
