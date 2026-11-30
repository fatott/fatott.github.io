// engine.js — parsing and valuation for the Berkshire valuator, a port of John Kish's
// Berkshire Hathaway Intrinsivaluator (1999–2014). No page code here: this file loads in the
// browser (as window.BrkEngine) and in Node (require). The method, the input syntax and the
// open interpretations are written down in SPEC.md; section names below refer to it.
//
// Units: dollar amounts are $ millions, shares are millions of Class A equivalents, so
// $M / shares gives dollars per A share. Rates are entered and resolved in percent;
// presentValue() converts discount and growth rates to decimals, and float coupons divide
// by 100 where they are formed in computeIV().
//
// KEY LIBRARIES, FUNCTIONS & PATTERNS
//   (function (root) { ... })(this)  wrapper that lets one file serve as a browser <script>
//                                    (sets window.BrkEngine) and a Node module (module.exports),
//                                    with no build step.
//   inputError / undefinedValue      the two failure kinds: a box that cannot be read, versus
//                                    readable inputs whose formula has no finite answer.
//   resolveRateToken, parseGrowth    interpreters for Kish's box syntax: # + - %P|F for rates;
//                                    g, g|y%p:tg, xM and a leading ! for growth.
//   presentValue                     growing perpetuity and multistage DCF (SPEC "Computation").
//   computeIV                        reads all boxes, values each piece, adds them up.

(function (root) {
  "use strict";

  // Bump on any change to this file; tests/engine.test.js pins each version to a hash of the
  // file, so an edit without a bump fails the tests.
  var ENGINE_VERSION = "1.1.0 (2026-11-29)";

  // Kish's fixed tax rates for the '!' prefix (SPEC "Input syntax"). They predate the 2017 tax
  // cut and are kept as he had them, because step 1 reproduces his numbers.
  var SUBSIDIARY_TAX_RATE = 0.35;
  var EQUITY_DIVIDEND_TAX_RATE = 0.14;

  // Class B shares were 1/30 of an A share until the 50-for-1 split of 2010-01-21, then 1/1500.
  var B_SPLIT_DATE = Date.UTC(2010, 0, 21);

  var SCENARIO_FIELDS = [
    "label", "treasury", "shares", "equityInvestments", "fixedInvestments",
    "financialProducts", "midAmericanBonds", "equityEarnings", "subsidiaryEarnings",
    "floatBHRG", "floatGEICO", "floatGRN", "deferredTaxes", "ltDebt", "priceA", "priceB"
  ];

  var ASSUMPTION_FIELDS = [
    "name", "key", "discount", "floatReturn", "subGrowth", "eqGrowth",
    "bhrgGrowth", "geicoGrowth", "grnGrowth", "bhrgCost", "geicoCost", "grnCost", "taxDeferral"
  ];

  // The three float pools, with the data field, growth field, cost field, and the position of
  // the pool's rate in a five-part discount specification (subsidiary, equity, BHRG, GEICO, GRN).
  var POOLS = [
    { id: "BHRG",  floatField: "floatBHRG",  growthField: "bhrgGrowth",  costField: "bhrgCost",  rateIndex: 2 },
    { id: "GEICO", floatField: "floatGEICO", growthField: "geicoGrowth", costField: "geicoCost", rateIndex: 3 },
    { id: "GRN",   floatField: "floatGRN",   growthField: "grnGrowth",   costField: "grnCost",   rateIndex: 4 }
  ];

  // ---- Errors -------------------------------------------------------------------------------
  // An input error means a box could not be read; the page flags the box and shows no numbers.
  // An undefined value means the inputs are readable but the formula has no finite answer
  // (for example growth at or above the discount rate); the page shows the reason.

  function inputError(message) {
    var e = new Error(message);
    e.kind = "input";
    return e;
  }

  function undefinedValue(message) {
    var e = new Error(message);
    e.kind = "undefined";
    return e;
  }

  // ---- Small parsers ------------------------------------------------------------------------

  var NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;

  function parseNumber(text) {
    var t = String(text).trim();
    if (!NUMBER_RE.test(t)) throw inputError('"' + text + '" is not a number');
    return parseFloat(t);
  }

  function isBlank(text) {
    return text === undefined || text === null || String(text).trim() === "";
  }

  function fmtPct(x) {
    return (Math.round(x * 100) / 100).toFixed(2) + "%";
  }

  // Resolved rates are rounded to 10 decimal places (in percent). Without this, Treasury 3.37
  // + 0.16 comes out as 3.5300000000000002, just above a typed growth of 3.53, and a growth
  // that equals the discount rate gives an astronomically large value instead of "undefined"
  // (SPEC I7). Ten places is far below any displayed precision.
  function roundRate(x) {
    return Math.round(x * 1e10) / 1e10;
  }

  // ---- Data rows ----------------------------------------------------------------------------

  // "12/31/13" -> UTC milliseconds for 2013-12-31; "Current" -> null.
  function parseLabelDate(label) {
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(label);
    if (!m) return null;
    var yy = parseInt(m[3], 10);
    var year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, parseInt(m[1], 10) - 1, parseInt(m[2], 10));
  }

  function parseScenario(raw) {
    var parts = raw.split(",");
    if (parts.length !== SCENARIO_FIELDS.length) {
      throw new Error("Scenario row has " + parts.length + " fields, expected " +
                      SCENARIO_FIELDS.length + ": " + raw);
    }
    var s = { raw: raw, label: parts[0].trim() };
    for (var i = 1; i < parts.length; i++) {
      var field = SCENARIO_FIELDS[i];
      var text = parts[i].trim();
      if (text === "N/A" && field === "equityEarnings") {
        s[field] = null;   // Kish had no look-through earnings for 1981–1988
      } else {
        s[field] = parseNumber(text);
      }
    }
    s.date = parseLabelDate(s.label);
    // The "Current" row (spring 2014) and every row from the split on use 1500.
    s.bDivisor = (s.date === null || s.date >= B_SPLIT_DATE) ? 1500 : 30;
    return s;
  }

  function parseAssumptionSet(raw) {
    var parts = raw.split(",");
    if (parts.length !== ASSUMPTION_FIELDS.length) {
      throw new Error("Assumption row has " + parts.length + " fields, expected " +
                      ASSUMPTION_FIELDS.length + ": " + raw);
    }
    var a = {};
    for (var i = 0; i < parts.length; i++) a[ASSUMPTION_FIELDS[i]] = parts[i].trim();
    return a;
  }

  // ---- Rate syntax (SPEC "Input syntax") ----------------------------------------------------

  // One discount-rate token. Returns { rate (percent), how (plain-language explanation) }.
  function resolveRateToken(token, treasury) {
    var r = resolveRateTokenUnrounded(token, treasury);
    return { rate: roundRate(r.rate), how: r.how };
  }

  var UNSIGNED_RE = "(\\d+\\.?\\d*|\\.\\d+)";
  var BLEND_RE = new RegExp("^%" + UNSIGNED_RE + "\\|" + UNSIGNED_RE + "$");

  function resolveRateTokenUnrounded(token, treasury) {
    var t = String(token === undefined ? "" : token).trim();
    if (t === "") return { rate: treasury, how: "Treasury " + fmtPct(treasury) };
    var c = t.charAt(0);
    if (c === "#") {
      var floor = Math.abs(parseNumber(t.slice(1)));
      return { rate: Math.max(treasury, floor),
               how: "Treasury " + fmtPct(treasury) + ", floor " + fmtPct(floor) };
    }
    if (c === "+" || c === "-") {
      var offset = parseNumber(t);
      return { rate: treasury + offset,
               how: "Treasury " + fmtPct(treasury) + (offset >= 0 ? " + " : " − ") + fmtPct(Math.abs(offset)) };
    }
    if (c === "%") {
      // Both parts are unsigned (SPEC I3): "%50|+2" would otherwise read as a fixed 2%.
      var m = BLEND_RE.exec(t);
      if (!m) throw inputError('blend "' + t + '" should look like %50|11 (two unsigned numbers)');
      var p = parseNumber(m[1]);
      var fixed = parseNumber(m[2]);
      if (p < 0 || p > 100) throw inputError("blend percentage must be between 0 and 100");
      return { rate: (p / 100) * fixed + (1 - p / 100) * treasury,
               how: p + "% of " + fmtPct(fixed) + " + " + (100 - p) + "% of Treasury " + fmtPct(treasury) };
    }
    var x = parseNumber(t);
    if (x === 0) return { rate: treasury, how: "Treasury " + fmtPct(treasury) };
    return { rate: x, how: "fixed" };
  }

  // The discount field: one token for all five values, or exactly five separated by ':'
  // (subsidiary, equity, BHRG, GEICO, GRN). Returns an array of five { rate, how }.
  function resolveDiscount(spec, treasury) {
    var s = String(spec === undefined ? "" : spec);
    var tokens = s.indexOf(":") >= 0 ? s.split(":") : [s, s, s, s, s];
    if (tokens.length !== 5) {
      throw inputError("a per-component discount rate needs exactly 5 parts " +
                       "(subsidiary:equity:BHRG:GEICO:GRN), found " + tokens.length);
    }
    return tokens.map(function (tok) { return resolveRateToken(tok, treasury); });
  }

  // The float-return field. Returns { mode: "rate", rate, how } or { mode: "equity", how }.
  function resolveFloatReturn(spec, treasury) {
    var r = resolveFloatReturnUnrounded(spec, treasury);
    if (r.mode === "rate") r.rate = roundRate(r.rate);
    return r;
  }

  function resolveFloatReturnUnrounded(spec, treasury) {
    var t = String(spec === undefined ? "" : spec).trim();
    if (t === "") return { mode: "rate", rate: treasury, how: "Treasury " + fmtPct(treasury) };
    if (t === "#") return { mode: "equity", how: "float valued as equity" };
    var c = t.charAt(0);
    if (c === "+" || c === "-") {
      var offset = parseNumber(t);
      return { mode: "rate", rate: treasury + offset,
               how: "Treasury " + fmtPct(treasury) + (offset >= 0 ? " + " : " − ") + fmtPct(Math.abs(offset)) };
    }
    return { mode: "rate", rate: parseNumber(t), how: "fixed" };
  }

  // ---- Growth syntax (SPEC "Input syntax") --------------------------------------------------
  // Returns one of:
  //   { kind: "market" }                                  equity at market value
  //   { kind: "simple", g, tax }                          constant perpetual growth g (percent)
  //   { kind: "multi", stages: [{g, years, payout}], tg, tax }
  //   { kind: "multiple", multiple, tax }                 value = multiple × input

  function parseGrowth(spec, opts) {
    opts = opts || {};
    var s = String(spec === undefined ? "" : spec).trim();
    if (s === "") return opts.blankIsMarket ? { kind: "market" } : { kind: "simple", g: 0, tax: false };

    var tax = false;
    if (s.charAt(0) === "!") {
      if (!opts.allowTax) throw inputError("'!' (after-tax) is not allowed in this field");
      tax = true;
      s = s.slice(1).trim();
      if (s === "") throw inputError("'!' must be followed by a growth specification");
    }

    if (s.charAt(0) === "x" || s.charAt(0) === "X") {
      return { kind: "multiple", multiple: parseNumber(s.slice(1)), tax: tax };
    }

    if (s.indexOf("|") >= 0) {
      var parts = s.split(":");
      if (parts.length < 2) throw inputError("a multistage growth needs a terminal rate after the last stage, e.g. 3|10:2");
      var tg = parseNumber(parts.pop());
      var stages = parts.map(function (part) {
        var m = /^([^|]+)\|([^%]+)(?:%(.+))?$/.exec(part.trim());
        if (!m) throw inputError('stage "' + part + '" should look like g|years or g|years%payout');
        var years = parseNumber(m[2]);
        if (years < 1 || Math.floor(years) !== years) {
          throw inputError("stage length must be a whole number of years, found " + m[2]);
        }
        var payout = m[3] === undefined ? 100 : parseNumber(m[3]);
        // A payout is a share of the stage's value, so 0–100 (SPEC I11).
        if (payout < 0 || payout > 100) throw inputError("payout % must be between 0 and 100, found " + m[3]);
        return { g: parseNumber(m[1]), years: years, payout: payout };
      });
      return { kind: "multi", stages: stages, tg: tg, tax: tax };
    }

    return { kind: "simple", g: parseNumber(s), tax: tax };
  }

  function describeGrowth(growth) {
    if (!growth) return "";
    var prefix = growth.tax ? "after tax, " : "";
    if (growth.kind === "market") return "at market value";
    if (growth.kind === "multiple") return prefix + growth.multiple + "× earnings";
    if (growth.kind === "simple") return prefix + growth.g + "% growth forever";
    var stageText = growth.stages.map(function (st) {
      return st.g + "% for " + st.years + " yrs" + (st.payout !== 100 ? " (" + st.payout + "% paid out)" : "");
    }).join(", then ");
    return prefix + stageText + ", then " + growth.tg + "% forever";
  }

  // ---- Present value (SPEC "Computation") ---------------------------------------------------
  // c0 is the trailing (year-0) amount; the first discounted amount is c0 grown one year.

  function presentValue(c0, discountPct, growth) {
    if (growth.kind === "multiple") return growth.multiple * c0;

    var k = discountPct / 100;
    // Discounting by (1+k)^t needs 1 + k > 0 (SPEC I8). A zero or negative k is allowed
    // otherwise: the formulas stay finite as long as growth is below it.
    if (!(k > -1)) throw undefinedValue("discount rate " + fmtPct(discountPct) + " is at or below −100%");

    if (growth.kind === "simple") {
      var g = growth.g / 100;
      if (k <= g) {
        throw undefinedValue("growth " + fmtPct(growth.g) + " is not below the discount rate " + fmtPct(discountPct));
      }
      return c0 * (1 + g) / (k - g);
    }

    if (growth.kind === "multi") {
      var tg = growth.tg / 100;
      // Only the terminal rate must be below k; the explicit stages are finite sums, so a
      // stage may grow at or above k (SPEC I12).
      if (k <= tg) {
        throw undefinedValue("terminal growth " + fmtPct(growth.tg) + " is not below the discount rate " + fmtPct(discountPct));
      }
      var cash = c0;
      var year = 0;
      var total = 0;
      growth.stages.forEach(function (stage) {
        var stagePV = 0;
        for (var i = 0; i < stage.years; i++) {
          year += 1;
          cash *= 1 + stage.g / 100;
          stagePV += cash / Math.pow(1 + k, year);
        }
        // Payout %: only this share of the stage's value counts; the rest funds the growth.
        total += stagePV * stage.payout / 100;
      });
      var terminal = cash * (1 + tg) / (k - tg) / Math.pow(1 + k, year);
      return total + terminal;
    }

    throw new Error("presentValue: unknown growth kind " + growth.kind);
  }

  // ---- The valuation (SPEC "Computation") ---------------------------------------------------

  // Run fn; on an undefined value return { value: null, reason }, otherwise { value }.
  function component(fn) {
    try {
      return { value: fn(), reason: null };
    } catch (e) {
      if (e.kind === "undefined") return { value: null, reason: e.message };
      throw e;
    }
  }

  function computeIV(scenario, set) {
    var T = scenario.treasury;
    var errors = [];

    function read(field, fn) {
      try {
        return fn();
      } catch (e) {
        if (e.kind === "input") { errors.push({ field: field, message: e.message }); return null; }
        throw e;
      }
    }

    // 1. Read every box, collecting all problems at once.
    var rates = read("discount", function () { return resolveDiscount(set.discount, T); });
    var floatReturn = read("floatReturn", function () { return resolveFloatReturn(set.floatReturn, T); });
    var growth = {
      subGrowth: read("subGrowth", function () { return parseGrowth(set.subGrowth, { allowTax: true }); }),
      eqGrowth: read("eqGrowth", function () { return parseGrowth(set.eqGrowth, { allowTax: true, blankIsMarket: true }); })
    };
    var costs = {};
    POOLS.forEach(function (pool) {
      growth[pool.growthField] = read(pool.growthField, function () { return parseGrowth(set[pool.growthField], {}); });
      costs[pool.costField] = read(pool.costField, function () {
        return isBlank(set[pool.costField]) ? 0 : parseNumber(set[pool.costField]);
      });
    });
    var deferral = read("taxDeferral", function () {
      if (isBlank(set.taxDeferral)) return 100;   // SPEC I2: blank ignores deferred taxes
      var d = parseNumber(set.taxDeferral);
      if (d < 0 || d > 100) throw inputError("tax deferral must be between 0 and 100");
      return d;
    });

    // In float-as-equity mode each pool's first growth rate stands in for the float return,
    // so a pool valued with a multiple has no rate to use (SPEC I10).
    if (floatReturn && floatReturn.mode === "equity") {
      POOLS.forEach(function (pool) {
        var gr = growth[pool.growthField];
        if (gr && gr.kind === "multiple") {
          errors.push({ field: pool.growthField,
                        message: "with float return '#', this field needs a growth rate, not a multiple" });
        }
      });
    }

    var resolved = { rates: rates, floatReturn: floatReturn, growth: growth, costs: costs, deferral: deferral };
    if (errors.length) return { ok: false, errors: errors, resolved: resolved };

    // 2. Value each piece.
    var floatTotal = scenario.floatBHRG + scenario.floatGEICO + scenario.floatGRN;

    var equity = component(function () {
      var gr = growth.eqGrowth;
      if (gr.kind === "market") return scenario.equityInvestments;
      if (scenario.equityEarnings === null) {
        throw undefinedValue("no look-through earnings for " + scenario.label + "; leave equity growth blank to use market value");
      }
      var input = scenario.equityEarnings * (gr.tax ? 1 - EQUITY_DIVIDEND_TAX_RATE : 1);
      return presentValue(input, rates[1].rate, gr);
    });

    var investments = equity.value === null
      ? { value: null, reason: equity.reason }
      : { value: equity.value + scenario.fixedInvestments + scenario.financialProducts +
                 scenario.midAmericanBonds - floatTotal, reason: null };

    var subsidiaries = component(function () {
      var gr = growth.subGrowth;
      var input = scenario.subsidiaryEarnings * (gr.tax ? 1 - SUBSIDIARY_TAX_RATE : 1);
      return presentValue(input, rates[0].rate, gr);
    });

    var pools = {};
    POOLS.forEach(function (pool) {
      var F = scenario[pool.floatField];
      var gr = growth[pool.growthField];
      var cost = costs[pool.costField];
      var k = rates[pool.rateIndex].rate;
      pools[pool.id] = component(function () {
        if (floatReturn.mode === "equity") {
          var g1 = gr.kind === "simple" ? gr.g : gr.stages[0].g;
          return F + presentValue(F * (g1 - cost) / 100, k, gr);
        }
        return presentValue(F * (floatReturn.rate - cost) / 100, k, gr);
      });
    });

    var deferredTaxCharge = scenario.deferredTaxes * (1 - deferral / 100);

    // 3. Add up. Any undefined piece makes the total undefined; each reason names its piece.
    var pieces = [["Investments", investments], ["Operating subsidiaries", subsidiaries],
                  ["BHRG float", pools.BHRG], ["GEICO float", pools.GEICO], ["Gen Re float", pools.GRN]];
    var reasons = pieces.filter(function (p) { return p[1].value === null; })
                        .map(function (p) { return p[0] + ": " + p[1].reason; });
    var iv = null, ivPerA = null, ivPerB = null, pivA = null, pivB = null;
    if (reasons.length === 0) {
      iv = investments.value + subsidiaries.value + pools.BHRG.value + pools.GEICO.value + pools.GRN.value -
           deferredTaxCharge - scenario.ltDebt;
      ivPerA = iv / scenario.shares;
      ivPerB = ivPerA / scenario.bDivisor;
      // Price/IV is only meaningful for a positive value (SPEC I9).
      pivA = ivPerA > 0 ? scenario.priceA / ivPerA : null;
      pivB = ivPerB > 0 ? scenario.priceB / ivPerB : null;
    }

    return {
      ok: true,
      resolved: resolved,
      components: {
        investments: investments,           // equity value + fixed + fin. products + MidAm − float
        subsidiaries: subsidiaries,
        floatBHRG: pools.BHRG,
        floatGEICO: pools.GEICO,
        floatGRN: pools.GRN,
        deferredTaxCharge: { value: deferredTaxCharge, reason: null },
        ltDebt: { value: scenario.ltDebt, reason: null }
      },
      equityValue: equity,
      reasons: reasons,
      iv: iv,
      ivPerA: ivPerA,
      ivPerB: ivPerB,
      pivA: pivA,
      pivB: pivB
    };
  }

  // The "Intrinsimeter" (SPEC I4, I9): A-share price/IV across the year-end rows for one
  // assumption set, skipping "Current" and rows where the value is undefined or not positive.
  function historicalPIV(scenarios, set) {
    var points = [];
    scenarios.forEach(function (s) {
      if (s.date === null) return;
      var r = computeIV(s, set);
      if (r.ok && r.pivA !== null) points.push({ label: s.label, piv: r.pivA });
    });
    if (points.length === 0) return null;
    var vals = points.map(function (p) { return p.piv; });
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    return {
      points: points,
      min: Math.min.apply(null, vals),
      max: Math.max.apply(null, vals),
      mean: sum / vals.length
    };
  }

  var BrkEngine = {
    ENGINE_VERSION: ENGINE_VERSION,
    SUBSIDIARY_TAX_RATE: SUBSIDIARY_TAX_RATE,
    EQUITY_DIVIDEND_TAX_RATE: EQUITY_DIVIDEND_TAX_RATE,
    SCENARIO_FIELDS: SCENARIO_FIELDS,
    ASSUMPTION_FIELDS: ASSUMPTION_FIELDS,
    POOLS: POOLS,
    parseScenario: parseScenario,
    parseAssumptionSet: parseAssumptionSet,
    resolveRateToken: resolveRateToken,
    resolveDiscount: resolveDiscount,
    resolveFloatReturn: resolveFloatReturn,
    parseGrowth: parseGrowth,
    describeGrowth: describeGrowth,
    presentValue: presentValue,
    computeIV: computeIV,
    historicalPIV: historicalPIV
  };

  if (typeof module === "object" && module.exports) module.exports = BrkEngine;
  else root.BrkEngine = BrkEngine;
})(this);
