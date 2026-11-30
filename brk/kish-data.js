// kish-data.js — John Kish's Berkshire Hathaway Intrinsivaluator data and preset assumption sets.
//
// SOURCE: the <param> tags of Kish's Java applet, as archived by the Wayback Machine:
//   https://web.archive.org/web/20181008075028/http://creativeacademics.com:80/finance/IV.html
//   (snapshot 2018-10-08; Kish's last data update was 2014-05-02)
// RETRIEVED: 2026-11-29, read from the archived page in a browser.
// TRANSCRIPTION CHECK: the five assumption strings, then the 34 scenario strings, joined with "\n",
//   have SHA-256 5de8e5513a5d3d138d9cda265cc388cc47b7796710da774b8464cf59d6092c3e, the same hash
//   computed on the archived page itself. tests/engine.test.js re-checks it on every run.
//   To recompute it from the source, open the snapshot above in a browser and run in its console:
//     const v = [...document.querySelectorAll('applet param')];
//     const pick = p => v.filter(e => e.name.startsWith(p)).map(e => e.getAttribute('value'));
//     const s = pick('assumption').join('\n') + '\n' + pick('scenario').join('\n');
//     [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
//       .map(b => b.toString(16).padStart(2, '0')).join('')
//   (The params appear in page order assumption0..4 then scenario0..33.)
//
// THESE ARE KISH'S NUMBERS, copied verbatim. They are not recomputed here. Field definitions are
// his (see SPEC.md). Spot check against Berkshire, 2026-11-29, secondary sources only (the 10-K
// itself was not read): the 12/31/13 floats sum to $77,240M, and Berkshire's year-end 2013
// earnings release (SEC 8-K exhibit 99.2, as quoted in search results) gives float of
// "approximately $77 billion". The 12/31/13 prices 177,900 (A) and 118.56 (B) match the 2013
// closes reported by 24/7 Wall St. and CNBC. No other values were checked.
//
// Scenario field order (dollar amounts in $ millions):
//   0 label ("Current" = his last update, spring 2014; else year-end mm/dd/yy)
//   1 30-year Treasury yield, %       2 shares, millions of Class A equivalents
//   3 equity investments              4 fixed investments
//   5 financial products (net)        6 MidAmerican bonds
//   7 equity (look-through) earnings, "N/A" where he had no data
//   8 subsidiary pretax earnings      9 BHRG float
//  10 GEICO + other primary float    11 General Re float
//  12 deferred taxes                 13 LT debt
//  14 Class A price                  15 Class B price (pre-1996 rows are A/30)
//
// Assumption field order (a single space means blank):
//   0 name  1 key  2 discount rate  3 float return  4 subsidiary growth  5 equity growth
//   6 BHRG growth  7 GEICO growth  8 GRN growth  9 BHRG cost  10 GEICO cost  11 GRN cost
//   12 tax deferral %

var KISH_ASSUMPTIONS_RAW = [
  "More Conservative (M),M,#7,#,x12, ,0,0,0,0,0,0,35",
  "Conservative (C),C,#7,#,0, ,0,0,0,0,0,0,100",
  "Optimistic (O),O,#7,8.5,3|10:2.0, ,4|10:2.0,7|10:2.0,2|10:2.0,3.0,-2.0,2.0,50",
  "Cost of Capital (W),W,11:11:%50|11:%50|11:%50|11,8.5,5|10:2.0, ,4|10:2.0,7|10:2.0,2|10:2.0,3.0,-2.0,2.0,50",
  "Liquidation (L),L, , ,!x10, ,0,0,0,0,0,0,0"
];

var KISH_SCENARIOS_RAW = [
  "Current,3.37,1.644,141272,71339,7018,0,7189,14456,37231,19996,20013,58216,12902,192255,128.09",
  "12/31/13,3.96,1.644,139909,71339,7018,0,7189,14456,37231,19996,20013,57442,12902,177900,118.56",
  "12/31/12,2.95,1.643,103719,73807,4097,0,6634,13125,34821,18176,20128,44494,13636,134060,89.7",
  "12/31/11,2.89,1.651,89174,64735,-346,0,5508,11960,33728,17129,19714,37804,13768,114755,76.30",
  "12/31/10,4.36,1.648,79152,68570,958,0,5103,9547,30370,15413,20049,36352,12471,120450,80.11",
  "12/31/09,4.64,1.549,85542,60440,2227,0,3881,4027,26223,14674,21014,19225,3719,99200,3286",
  "12/31/08,2.69,1.549,70612,51417,-6246,0,3766,5853,24221,13193,21074,10280,4349,96600,3214",
  "12/31/07,4.46,1.548,74999,66218,3569,0,4405,6266,23692,11997,23009,18825,2680,141600,4736",
  "12/31/06,4.82,1.543,62438,63277,5687,0,3752,5482,16860,11200,22827,18460,3698,109990,3666",
  "12/31/05,4.55,1.541,47724,67891,4028,0,2773,3822,16233,10134,22920,13649,3583,88350,2936",
  "12/31/04,4.82,1.539,40072,61388,9674,1478,1947,3147,15278,7696,23120,12247,3450,87900,2936",
  "12/31/03,5.11,1.537,38648,55800,6375,1578,1348,2586,13948,6618,23654,11479,4182,84250,2815",
  "12/31/02,4.98,1.535,32407,46662,4852,1728,1066,2356,14339,4678,22207,8051,4807,72750,2423",
  "12/31/01,5.58,1.528,30650,41822,3800,455,827,1702,11947,4251,19310,7021,3485,75600,2525",
  "12/31/00,5.53,1.526,39265,37830,2099,455,1233,869,8403,3943,15525,10125,2699,71000,2373",
  "12/31/99,6.48,1.521,39508,34507,2006,0,1183,704,6688,3444,15166,9566,2465,56100,1830",
  "12/31/98,5.08,1.518,39761,34828,1464,0,1133,635,4720,3125,14909,11762,2385,70000,2350",
  "12/31/97,5.92,1.234,36248,11300,192,0,1210,616,4469,2917,0,10539,2267,46000,1529",
  "12/31/96,6.64,1.232,27751,7787,118,0,1071,376,4028,2872,0,6838,1944,34100,1106",
  "12/31/95,5.95,1.187,22823,3539,72,0,934,329,3800,0,0,5500,1062,31500,1050",
  "12/31/94,7.88,1.178,16260,2105,155,0,854,324,3400,0,0,3294,811,20400,680",
  "12/31/93,6.35,1.149,12540,3947,117,0,746,268,2760,0,0,3030,972,16325,544",
  "12/31/92,7.39,1.149,11653,3295,0,0,584,261,2510,0,0,2517,1300,11750,392",
  "12/31/91,7.40,1.146,9183,3100,0,0,475,217,2070,0,0,1929,1255,9050,302",
  "12/31/90,8.24,1.146,5686,3308,0,0,495,216,1632,0,0,1112,1239,6675,223",
  "12/31/89,7.97,1.146,5262,3001,0,0,262,208,1540,0,0,1129,1008,8675,289",
  "12/31/88,9.00,1.146,4289,1380,0,0,N/A,207,1540,0,0,599,480,4700,157",
  "12/31/87,8.95,1.146,2329,2096,0,0,N/A,186,1508,0,0,506,132,2950,98",
  "12/31/86,7.60,1.146,1872,1417,0,0,N/A,164,1078,0,0,414,95,2820,94",
  "12/31/85,9.34,1.146,1183,1493,0,0,N/A,91,515,0,0,284,18,2430,81",
  "12/31/84,11.58,1.146,1236,308,0,0,N/A,82,264,0,0,178,127,1275,42",
  "12/31/83,11.84,1.146,1232,290,0,0,N/A,79,243,0,0,194,129,1310,44",
  "12/31/82,10.64,0.987,921,248,0,0,N/A,34,227,0,0,149,138,775,26",
  "12/31/81,13.61,0.987,641,277,0,0,N/A,33,235,0,0,87,98,560,19"
];

if (typeof module === "object" && module.exports) {
  module.exports = { KISH_ASSUMPTIONS_RAW: KISH_ASSUMPTIONS_RAW, KISH_SCENARIOS_RAW: KISH_SCENARIOS_RAW };
}
