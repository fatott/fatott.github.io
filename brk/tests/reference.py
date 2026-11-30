"""Independent reference implementation of the Berkshire valuator formulas (SPEC.md).

Written from SPEC.md, not translated from engine.js, so that the two implementations can catch
each other's coding errors. They cannot catch a misreading of Kish's method that both share.

Scope: this checks VALUES on Kish's preset inputs. It parses only the syntax the presets use and
does no input validation, so it is not a cross-check of engine.js's parser or error handling
(engine.test.js tests those directly).

Reads the verbatim data in ../kish-data.js, values every scenario row under each of Kish's five
preset assumption sets, and writes reference_values.json beside this file. engine.test.js
compares the JavaScript engine against that file.

Run from anywhere:  python brk/tests/reference.py
Standard library only (written against Python 3.13; needs 3.8+).

KEY LIBRARIES, FUNCTIONS & PATTERNS
  re.findall on kish-data.js   reads the quoted data strings out of the JavaScript file, so both
                               implementations value exactly the same data.
  hashlib.sha256               the output records the hash of the data and of this script;
                               engine.test.js refuses reference values that are stale for either.
  Undefined (exception)        the formula has no finite answer (e.g. growth >= discount rate).
"""

import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_JS = HERE.parent / "kish-data.js"
OUT_JSON = HERE / "reference_values.json"

SUB_TAX = 0.35        # Kish's '!' on subsidiary earnings
EQ_TAX = 0.14         # Kish's '!' on equity earnings
SPLIT_YEAR_MONTH_DAY = (2010, 1, 21)   # B shares 1/30 of A before, 1/1500 from this date

NUM = r"[+-]?(?:\d+\.?\d*|\.\d+)"


class Undefined(Exception):
    """The formula has no finite answer for these inputs (e.g. growth >= discount rate)."""


# ---------------------------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------------------------

def read_raw_arrays():
    text = DATA_JS.read_text(encoding="utf-8")

    def array(name):
        block = re.search(name + r"\s*=\s*\[(.*?)\];", text, re.S).group(1)
        return re.findall(r'"([^"]*)"', block)

    return array("KISH_ASSUMPTIONS_RAW"), array("KISH_SCENARIOS_RAW")


def scenario_from_raw(raw):
    f = raw.split(",")
    assert len(f) == 16, raw
    num = lambda s: None if s == "N/A" else float(s)
    label = f[0]
    m = re.fullmatch(r"(\d+)/(\d+)/(\d\d)", label)
    if m:
        yy = int(m.group(3))
        ymd = (1900 + yy if yy >= 50 else 2000 + yy, int(m.group(1)), int(m.group(2)))
        b_div = 30 if ymd < SPLIT_YEAR_MONTH_DAY else 1500
    else:
        ymd, b_div = None, 1500     # the "Current" row, spring 2014
    return {
        "label": label, "ymd": ymd, "b_div": b_div,
        "T": num(f[1]), "shares": num(f[2]), "eq_inv": num(f[3]), "fixed": num(f[4]),
        "fin_prod": num(f[5]), "midam": num(f[6]), "eq_earn": num(f[7]), "sub_earn": num(f[8]),
        "floats": [num(f[9]), num(f[10]), num(f[11])],   # BHRG, GEICO, GRN
        "dtl": num(f[12]), "debt": num(f[13]), "price_a": num(f[14]), "price_b": num(f[15]),
    }


def assumptions_from_raw(raw):
    f = [x.strip() for x in raw.split(",")]
    assert len(f) == 13, raw
    return {
        "name": f[0], "key": f[1], "discount": f[2], "float_return": f[3],
        "sub_growth": f[4], "eq_growth": f[5], "pool_growth": f[6:9], "pool_cost": f[9:12],
        "deferral": f[12],
    }


# ---------------------------------------------------------------------------------------------
# Syntax
# ---------------------------------------------------------------------------------------------

def rate_token(tok, T):
    # Rates are rounded to 10 decimals (percent) so that, e.g., 3.37 + 0.16 equals a typed 3.53
    # exactly (SPEC I7).
    return round(rate_token_unrounded(tok, T), 10)


def rate_token_unrounded(tok, T):
    tok = tok.strip()
    if tok == "":
        return T
    if tok[0] == "#":                       # Treasury with a floor
        return max(T, abs(float(tok[1:])))
    if tok[0] in "+-":                      # offset from Treasury
        return T + float(tok)
    if tok[0] == "%":                       # %P|F blend of a fixed rate and Treasury
        p, fixed = (float(x) for x in tok[1:].split("|"))
        return p / 100 * fixed + (1 - p / 100) * T
    x = float(tok)
    return T if x == 0 else x


def discount_rates(spec, T):
    parts = spec.split(":") if ":" in spec else [spec] * 5
    assert len(parts) == 5, spec
    return [rate_token(p, T) for p in parts]   # sub, equity, BHRG, GEICO, GRN


def growth_spec(spec):
    """Returns (tax, kind, payload)."""
    s = spec.strip()
    tax = s.startswith("!")
    if tax:
        s = s[1:].strip()
    if s == "":
        return tax, "blank", None
    if s[0] in "xX":
        return tax, "multiple", float(s[1:])
    if "|" in s:
        *stage_texts, terminal = s.split(":")
        stages = []
        for st in stage_texts:
            m = re.fullmatch(r"(" + NUM + r")\|(\d+)(?:%(" + NUM + r"))?", st.strip())
            stages.append((float(m.group(1)), int(m.group(2)),
                           float(m.group(3)) if m.group(3) else 100.0))
        return tax, "multi", (stages, float(terminal))
    return tax, "simple", float(s)


# ---------------------------------------------------------------------------------------------
# Present value
# ---------------------------------------------------------------------------------------------

def pv(c0, k_pct, kind, payload):
    if kind == "multiple":
        return payload * c0
    k = k_pct / 100
    if k <= -1:                      # (1+k)^t needs 1 + k > 0 (SPEC I8)
        raise Undefined("discount rate at or below -100%")
    if kind in ("simple", "blank"):
        g = (payload or 0.0) / 100
        if k <= g:
            raise Undefined("growth not below discount rate")
        return c0 * (1 + g) / (k - g)
    stages, terminal = payload
    tg = terminal / 100
    if k <= tg:
        raise Undefined("terminal growth not below discount rate")
    # Build the explicit yearly cash flows with each year's payout weight, then discount.
    flows = []                      # (year, cash, weight)
    cash = c0
    for g, years, payout in stages:
        for _ in range(years):
            cash *= 1 + g / 100
            flows.append((len(flows) + 1, cash, payout / 100))
    explicit = sum(w * c / (1 + k) ** t for t, c, w in flows)
    n = len(flows)
    return explicit + (cash * (1 + tg) / (k - tg)) / (1 + k) ** n


# ---------------------------------------------------------------------------------------------
# Valuation
# ---------------------------------------------------------------------------------------------

def value(sc, a):
    T = sc["T"]
    k = discount_rates(a["discount"], T)

    # Investments, with equity at market unless an equity growth is given.
    eq_tax, eq_kind, eq_payload = growth_spec(a["eq_growth"])
    if eq_kind == "blank":
        equity = sc["eq_inv"]
    else:
        if sc["eq_earn"] is None:
            raise Undefined("no look-through earnings")
        equity = pv(sc["eq_earn"] * (1 - EQ_TAX if eq_tax else 1), k[1], eq_kind, eq_payload)
    investments = equity + sc["fixed"] + sc["fin_prod"] + sc["midam"] - sum(sc["floats"])

    # Operating subsidiaries.
    sub_tax, sub_kind, sub_payload = growth_spec(a["sub_growth"])
    subsidiaries = pv(sc["sub_earn"] * (1 - SUB_TAX if sub_tax else 1), k[0], sub_kind, sub_payload)

    # Float pools.
    fr = a["float_return"].strip()
    float_value = 0.0
    for i, F in enumerate(sc["floats"]):
        _, kind, payload = growth_spec(a["pool_growth"][i])
        cost = float(a["pool_cost"][i]) if a["pool_cost"][i].strip() else 0.0
        if fr == "#":
            first_g = 0.0 if kind == "blank" else (payload if kind == "simple" else payload[0][0][0])
            float_value += F + pv(F * (first_g - cost) / 100, k[2 + i], kind, payload)
        else:
            r = T if fr == "" else (T + float(fr) if fr[0] in "+-" else float(fr))
            r = round(r, 10)        # SPEC I7, as for discount rates
            float_value += pv(F * (r - cost) / 100, k[2 + i], kind, payload)

    deferral = 100.0 if a["deferral"].strip() == "" else float(a["deferral"])
    dtl_charge = sc["dtl"] * (1 - deferral / 100)

    iv = investments + subsidiaries + float_value - dtl_charge - sc["debt"]
    per_a = iv / sc["shares"]
    per_b = per_a / sc["b_div"]
    return {
        "iv": iv,
        "ivPerA": per_a,
        "ivPerB": per_b,
        "pivA": sc["price_a"] / per_a if per_a > 0 else None,
    }


def main():
    a_raw, s_raw = read_raw_arrays()
    joined = "\n".join(a_raw) + "\n" + "\n".join(s_raw)
    sha = hashlib.sha256(joined.encode("utf-8")).hexdigest()
    # Hash of this script with line endings normalized, so a Windows checkout (CRLF) and a
    # Unix checkout (LF) agree. engine.test.js recomputes it to detect an edited script whose
    # reference values were not regenerated.
    script_text = Path(__file__).read_text(encoding="utf-8").replace("\r\n", "\n")
    script_sha = hashlib.sha256(script_text.encode("utf-8")).hexdigest()

    sets = [assumptions_from_raw(r) for r in a_raw]
    scenarios = [scenario_from_raw(r) for r in s_raw]

    values = {}
    for a in sets:
        values[a["key"]] = {}
        for sc in scenarios:
            try:
                values[a["key"]][sc["label"]] = value(sc, a)
            except Undefined as e:
                values[a["key"]][sc["label"]] = {"undefined": str(e)}

    out = {
        "generated_by": "brk/tests/reference.py (independent Python implementation of SPEC.md)",
        "data_sha256": sha,
        "script_sha256": script_sha,
        "values": values,
    }
    OUT_JSON.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print("wrote", OUT_JSON, "data sha256", sha)
    # A few headline values for eyeballing.
    for key in values:
        v = values[key]["12/31/04"]
        print(f"  {key} 12/31/04: IV per A = {v.get('ivPerA', v)}")


if __name__ == "__main__":
    main()
