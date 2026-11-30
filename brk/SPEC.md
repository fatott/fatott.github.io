# Berkshire valuator — spec, step 1: a faithful port of Kish's Intrinsivaluator

Written 2026-11-29 before the build; revised the same day after the first code review (I7–I12
added, test list extended).

This file is served publicly once pushed (GitHub Pages publishes the whole repo).

## Goal

Rebuild John Kish's Berkshire Hathaway Intrinsivaluator (a Java applet he ran from 1999 to 2014) as
a static JavaScript page that gives the same answers his applet gave: same data, same five preset
assumption sets, same input syntax, same formulas. Step 1 is fidelity only. New data and modern
reporting categories are step 2; live data is step 3 (both out of scope here).

## Sources (recovered 2026-11-29 from the Wayback Machine)

| What | Where |
|---|---|
| Method, field definitions, input syntax, changelog 1999–2014 | `web.archive.org/web/20181008075028/http://creativeacademics.com:80/finance/IV.html` (page text) |
| All data (34 scenario rows) and the 5 presets | same page, the applet's `<param>` tags (`scenario0..33`, `assumption0..4`) |
| Exact multistage-DCF procedure, payout-% rule, worked examples | `web.archive.org/web/20181008084321/http://www.creativeacademics.com/finance/dcf.html` |
| Pointer to the tool | Larkin, Covestor blog, 2012-07-02 (`investing.interactiveadvisors.com/2012/07/why-i-loaded-up-on-berkshire-hathaway-shares-in-june`) |

The applet binaries (`iv.jar`, `DCF.jar`) were not downloaded and are not needed.

## Data — MUST

- `kish-data.js` holds all 34 scenario rows and 5 presets transcribed verbatim from the
  `<param>` tags, with a header naming the source URL, snapshot timestamp, retrieval date, field
  order and units, and stating that the values are Kish's, not recomputed and not re-verified
  against Berkshire's filings.
- Scenario fields, in `<param>` order (all dollar amounts in $ millions):

| # | Field | Notes |
|---|---|---|
| 0 | Label | `Current` (Kish's last update, spring 2014), then `12/31/13` … `12/31/81` |
| 1 | LT Treasury yield, % | 30-year |
| 2 | Shares | millions of Class A equivalents |
| 3 | Equity investments | equities + other investments |
| 4 | Fixed investments | cash + fixed maturities (his definition) |
| 5 | Financial products | assets − liabilities of that business |
| 6 | MidAmerican bonds | nonzero 2000–2004 only |
| 7 | Equity earnings | look-through, incl. dividends; `N/A` for 1981–1988 |
| 8 | Subsidiary earnings | pretax, non-insurance, non-investment (his definition) |
| 9 | BHRG float | |
| 10 | GEICO float | includes other primary insurers |
| 11 | General Re float | |
| 12 | Deferred taxes | |
| 13 | LT debt | investment-agreement borrowings + other debt |
| 14 | Class A price | year-end close, or the price on the day of the update |
| 15 | Class B price | pre-1996 rows are A/30 (synthetic) |

Evidence for this field order, from the data itself: `N/A` appears only in field 7 and only for
1981–1988, matching his note that early equity-earnings data was missing. Field 10 (GEICO) is 0
through 1995 and nonzero from 1996, when Berkshire acquired all of GEICO. Field 11 (Gen Re) is 0
through 1997 and nonzero from 1998, when the Gen Re deal closed. Field 6 is nonzero only for
2000–2004. Field 2 steps up in 1998, the year of the Gen Re share issuance. Two 12/31/13 values
were spot-checked on 2026-11-29 against secondary sources (the 10-K itself was not read): the
floats sum to $77,240M against Berkshire's reported "approximately $77 billion", and both prices
match the reported 2013 closes. Sources are in the `kish-data.js` header.

## Preset assumption sets — MUST (verbatim from `assumption0..4`)

| Set | Discount | Float return | Sub growth | Equity growth | BHRG / GEICO / GRN growth | BHRG / GEICO / GRN cost | Tax deferral % |
|---|---|---|---|---|---|---|---|
| More Conservative (M) | `#7` | `#` | `x12` | blank | 0 / 0 / 0 | 0 / 0 / 0 | 35 |
| Conservative (C) | `#7` | `#` | `0` | blank | 0 / 0 / 0 | 0 / 0 / 0 | 100 |
| Optimistic (O) | `#7` | `8.5` | `3\|10:2.0` | blank | `4\|10:2.0` / `7\|10:2.0` / `2\|10:2.0` | 3.0 / −2.0 / 2.0 | 50 |
| Cost of Capital (W) | `11:11:%50\|11:%50\|11:%50\|11` | `8.5` | `5\|10:2.0` | blank | `4\|10:2.0` / `7\|10:2.0` / `2\|10:2.0` | 3.0 / −2.0 / 2.0 | 50 |
| Liquidation (L) | blank | blank | `!x10` | blank | 0 / 0 / 0 | 0 / 0 / 0 | 0 |

## Input syntax — MUST (all rates in percent; T = the scenario's Treasury yield)

- **Discount rate**: one token, or exactly five separated by `:` in the order subsidiary, equity,
  BHRG, GEICO, GRN. Each token is one of: blank or `0` → T; a positive number → itself; `+x` →
  T + x; `-x` → T − x; `#x` → max(T, |x|); `%P|F` → (P/100)·F + (1 − P/100)·T.
- **Float return**: blank → T; a number → itself; `+x` / `-x` → T ± x; `#` → float-as-equity mode
  (see Computation).
- **Growth fields** (subsidiary, equity, three float pools): a number g → constant perpetual
  growth; `g1|y1[%p1]:g2|y2[%p2]:…:tg` → multistage, with optional payout % per stage (default
  100); `xM` → value = M × the year-0 input, no discounting. A leading `!` applies a tax to the
  input: 35% on subsidiary earnings, 14% on equity earnings; it is invalid on float pools. Blank →
  0, except blank equity growth, which means equity investments are taken at market value.
  In growth fields a leading `-` is a negative growth rate, never an offset from T.
- **Float costs**: a plain number, percent of float per year; negative means underwriting profit,
  so `-2` is −2%, not T − 2. Blank → 0.
- **Tax deferral**: percent of deferred taxes not counted as a liability. Blank → 100.

## Computation — MUST

Notation: k = the applicable discount rate, c0 = year-0 input, all rates as decimals.

- Simple growth: PV = c0·(1+g) / (k − g).
- Multistage: c_t = c_(t−1)·(1 + g of the stage containing year t); stage value =
  (p/100)·Σ c_t/(1+k)^t over that stage's years; terminal value = c_N·(1+tg)/(k − tg)/(1+k)^N, N
  = total explicit years; PV = Σ stage values + terminal value.
- If k ≤ g for simple growth, k ≤ tg for multistage growth (I12), or k ≤ −100% (I8), that
  component is undefined: show it as undefined, and the IV as undefined. Never clip or substitute.
- Equity value = equity investments (equity growth blank), else PV of equity earnings at k₂. If
  equity earnings are `N/A`, IV is undefined for that row.
- Investments = equity value + fixed + financial products + MidAmerican − (F_BHRG + F_GEICO + F_GRN).
- Subsidiaries = PV of subsidiary earnings at k₁.
- Each float pool i at its rate k₃..k₅: coupon = F_i·(float return − cost_i), valued with that
  pool's growth spec. In `#` mode, the pool is worth F_i + the PV of a coupon F_i·(g1_i − cost_i),
  where g1_i is the pool's first-stage (or only) growth rate.
- Deferred-tax charge = deferred taxes × (1 − deferral/100).
- IV ($M) = Investments + Subsidiaries + Σ float pools − deferred-tax charge − LT debt.
- IV per A share = IV / shares. IV per B share = IV per A / 30 for rows dated before 2010-01-21,
  / 1500 from then on (the `Current` row uses 1500). P/IV = price / IV, for A and B.
- No intermediate rounding of values (resolved rates are rounded to 10 decimal places, I7).
  Display whole dollars per A share and in $ millions, and cents per B share.

## Interface

MUST
- A scenario dropdown (`Current`, then 12/31/13 back to 12/31/81) and an assumption-set dropdown
  (M, C, O, W, L).
- Eleven text boxes in Kish's syntax: discount rate, float return, five growth fields, three float
  costs, tax deferral. Choosing a preset fills them. Editing any box creates a `User` set, which
  stays in the dropdown for the session so it can be compared with the presets. Changing the
  scenario keeps the active assumption set.
- The selected row's data shown read-only.
- Outputs, each as $ millions and per A share: investments net of float, subsidiaries, each float
  pool, deferred-tax charge, LT debt; then IV, IV per A, IV per B, both prices, and P/IV for A and B.
- Recalculate on every change. A box that fails to parse is flagged with a reason, and outputs show
  `—` rather than stale numbers.

SHOULD
- Beside each box, show what it resolved to, e.g. `#7 → 7.00% (Treasury 3.96%, floor 7)`.
- The "Intrinsimeter": for the active set, a bar spanning the lowest to highest A-share P/IV across
  the year-end rows, a mark at the historical average, and a pointer at the selected row.
- A chart of the selected row's IV per A under each preset and `User`, with the price marked.
- Help text written fresh for this page, covering the syntax with examples. Kish's prose is not copied.
- Usable at phone width.
- A footer naming the data source (Kish, archived 2018-10-08 snapshot) and an engine version
  string, so a screenshot of a result can be traced to the code that produced it. The tests pin
  each version string to a hash of `engine.js`, so the string cannot go stale silently.

MAY
- A history chart of price against IV for the active set, 1981–2014.
- Keep the `User` set across visits with localStorage, as the site's games do.
- A link from the main fatott.com page (this edits `index.html`; owner's call).

## Files

- `brk/index.html`: interface only.
- `brk/engine.js`: parsing and computation only, with no page code; loads in the browser and in Node.
- `brk/kish-data.js`: the transcribed data and presets, with the provenance header.
- `brk/tests/engine.test.js`: Node, no packages.
- `brk/tests/reference.py`: an independent Python implementation of the same formulas.

## Tests — MUST

1. Kish's DCF-page examples: c0 = 1000, k = 10%, g = 0 → 10,000; g = 5% → 21,000.
2. Closed-form and multistage PVs (with and without payout %) agree with a brute-force sum over
   3,000 years to within 0.01%.
3. Parser cases: `#7` at T = 3.96 → 7; `#7` at T = 8 → 8; `+2`; `-1`; `%50|11` at T = 3.96 → 7.48;
   blank → T; `0` → T; `x12`; `!x10`; `3|10:2.0`; `15|5:10|7:5`; `15|5%50:5`; malformed input rejected.
4. Conservative on the 12/31/04 row → $100,142 per A share (±$1). That figure is a hand
   calculation, not Kish's. The only number Kish published to compare it with is loose: his
   2005-03-05 changelog says Conservative IV "passes 100K" after the 2004 annual update. His
   `Current` row then carried March 2005 investment values, not the 12/31/04 row, so the test
   shows consistency with his note, not a match.
5. JavaScript and Python agree to within $1 per share for all 5 presets × 34 rows. This catches
   coding errors in either one. It compares values on the preset inputs only; `reference.py` does
   no input validation, so it is not a check on the parser. It cannot catch a misreading of Kish's
   method that both share, and the Optimistic and Cost of Capital presets have no published Kish
   output to check against.
6. Undefined cases: k ≤ g; k ≤ tg; k ≤ −100%; `N/A` equity earnings with look-through valuation.
   Input errors: `!` on a float pool; a multiple with float return `#`; signed blend parts;
   percentages out of range.
7. Boundary (I7): the `Current` row with discount `+0.16` and subsidiary growth `3.53` is undefined.
8. A zero or negative discount rate gives the closed-form value while growth is below it (I8); a
   negative value has no price/value ratio (I9).
9. The hash of `engine.js` matches the pin for its `ENGINE_VERSION`.

## Open items

DEFAULT (cosmetic; the owner can change any of these without rework)
- D1. Name: placeholder "Fat Ott's Berkshire Valuator". Not "Intrinsivaluator", which is Kish's name.
- D2. Location: `fatott-site/brk/`, served at `fatott.com/brk/`.
- D3. Look: fatott.com's dark palette, with numbers in a plain readable font.

INTERPRETED (readings of Kish's text that his published numbers cannot test)
- I1. `#` float mode with nonzero growth or cost: the formula above. It does not affect any preset,
  because every `#` preset has zero growth and zero cost.
- I2. Blank tax deferral = 100, from his note that all-blank inputs ignore deferred taxes.
- I3. In `%P|F`, both P and F are unsigned numbers; a `#`, `+` or `-` on either is an input error
  (otherwise `%50|+2` would silently read as a fixed 2%). The per-component discount form needs
  exactly five entries (an older four-entry form appears in his 2000 changelog and is not supported).
- I4. The Intrinsimeter uses A-share P/IV across the year-end rows only, excluding `Current` and
  undefined rows.
- I5. The B-share divisor switches from 30 to 1500 at the 2010-01-21 split.
- I6. Payout % scales only the explicit-stage PVs, not the terminal value. His DCF page reads that way.
- I7. Resolved rates (discount and float return) are rounded to 10 decimal places in percent, so
  that a growth rate equal in decimal to a computed rate (3.37 + 0.16 vs 3.53) is caught as k ≤ g
  rather than slipping past by a floating-point hair and producing an enormous value.
- I8. A discount rate at or below −100% is undefined, since (1+k)^t needs 1 + k > 0. A zero or
  negative rate above that is allowed: the formulas stay finite while growth is below it.
- I9. Price/value is shown only for a positive value. For a value at or below zero the page shows
  "—" with "value is not positive", and the Intrinsimeter skips that row.
- I10. With float return `#`, a float-growth field may not be a multiple (`x10`): `#` mode needs
  the pool's first growth rate, and a multiple has none. It is an input error.
- I11. The blend percentage, the payout % and the tax deferral must each be between 0 and 100;
  anything else is an input error. Kish gives no ranges; these are the only meaningful ones.
- I12. In multistage growth only the terminal rate must be below the discount rate. The explicit
  stages are finite sums, so a stage may grow at or above k. This reading matters for the presets:
  Optimistic's 7% GEICO stage growth equals its 7% discount rate in most years, and would make that
  preset undefined under a literal "k ≤ g" reading.

## Attribution and publishing

- The page credits John Kish and links the archived original. His data rows and presets are used as
  facts, with attribution; his code and prose are not copied.
- Build and preview locally (`.claude/launch.json` already defines a static server on port 8123).
  Pushing publishes to fatott.com and needs the owner's explicit yes.
- Before it is presented: the code-review loop runs on `engine.js` and the page, and the handover
  names anything not executed (for example, phone-width layout).

## Known limits (stated on the page)

- Reproducing Kish's numbers certifies the arithmetic, not his data definitions or his assumptions.
- The data ends in spring 2014. Step 2 adds 2014 onward and must map categories that no longer
  exist (Gen Re reported separately, Financial Products, MidAmerican bonds), and must revisit his
  fixed 35% and 14% tax rates, which predate the 2017 tax cut.
