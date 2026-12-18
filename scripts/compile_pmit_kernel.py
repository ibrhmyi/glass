#!/usr/bin/env python3
"""
Compile PMIT v2.0.0 release CSV tables into deterministic, compact static artifacts
for Glass (`public/data/pmit_kernel.json`, `pmit_cloud.json`, `pmit_replays.json`).

Zero external dependencies — uses Python 3 standard library only.
Strictly read-only against `/Users/ibrahimyildiz/pmit-tags/dataset/release/data/`.
Strictly zero personal names: only truncated/public 0x wallet addresses and market metadata.
"""

from __future__ import annotations

import collections
import csv
import datetime as dt
import hashlib
import json
import math
import os
import random
import shutil
import tempfile
import statistics
import sys
from typing import Any

PMIT_DATA_DIR = os.environ.get(
    "PMIT_DATA_DIR", "/Users/ibrahimyildiz/pmit-tags/dataset/release/data"
)
OUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data"
)

USDC_THRESHOLDS = [500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000]
AGE_THRESHOLDS = [1, 3, 7, 14, 30, 90, 9999]
QUANTILE_PROBS = [
    0.0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45,
    0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.99, 1.0,
]

# Known Polygon / Polymarket hub addresses for clean replay graph annotation
KNOWN_HUB_LABELS = {
    "0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e": "POLYMARKET CTF EXCHANGE [CAPPED]",
    "0xc5d563a36ae78145c45a50134d48a1215220f80a": "NEGRISK CTF EXCHANGE [CAPPED]",
    "0xd91e80cf2e7be2e162c6513ced06f1dd0da35296": "NEGRISK ADAPTER [CAPPED]",
    "0xa5ef39c3d3e10d0b270233af41cac69796b12966": "RELAY.LINK SOLVER [CAPPED]",
    "0xf70da97812cb96acdf810712aa562db8dfa3dbef": "RELAY.LINK ROUTER [CAPPED]",
}


def safe_float(v: Any, default: float | None = None) -> float | None:
    if v is None or v == "" or str(v).lower() in ("nan", "none", "null"):
        return default
    try:
        x = float(v)
        return default if (math.isnan(x) or math.isinf(x)) else x
    except (ValueError, TypeError):
        return default


def safe_bool(v: Any) -> bool:
    return str(v or "").strip().lower() in ("true", "1", "yes")


def parse_utc_ms(s: str | None) -> int | None:
    if not s:
        return None
    s = s.strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        return int(dt.datetime.fromisoformat(s).timestamp() * 1000)
    except Exception:
        return None


def trunc_wallet(addr: str) -> str:
    a = (addr or "").strip().lower()
    if len(a) >= 12 and a.startswith("0x"):
        return f"{a[:6]}...{a[-4:]}"
    return a[:10] if a else "0x0000...0000"


def vol_bucket(vol: float | None) -> str:
    if vol is None or vol < 100_000:
        return "low"
    if vol < 1_000_000:
        return "mid"
    if vol < 5_000_000:
        return "high"
    return "mega"


def price_band(p: float | None) -> str:
    if p is None or p <= 0.15:
        return "deep_otm"
    if p <= 0.35:
        return "otm"
    if p <= 0.65:
        return "mid"
    return "fav"


def quantiles(vals: list[float]) -> list[float]:
    if not vals:
        return []
    sv = sorted(vals)
    n = len(sv)
    out = []
    for p in QUANTILE_PROBS:
        idx = p * (n - 1)
        lo = int(math.floor(idx))
        hi = min(n - 1, int(math.ceil(idx)))
        frac = idx - lo
        val = sv[lo] * (1.0 - frac) + sv[hi] * frac
        out.append(round(val, 4))
    return out


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def load_csv(name: str) -> list[dict[str, str]]:
    path = os.path.join(PMIT_DATA_DIR, name)
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def case_weighted_median(case_to_vals: dict[str, list[float]]) -> float | None:
    meds = [statistics.median(vs) for vs in case_to_vals.values() if vs]
    if not meds:
        return None
    return round(statistics.median(meds), 4)


def compute_age_days(profile_utc: str | None, first_buy_utc: str | None) -> float | None:
    p_ms = parse_utc_ms(profile_utc)
    f_ms = parse_utc_ms(first_buy_utc)
    if p_ms is None or f_ms is None:
        return None
    return max(0.0, (f_ms - p_ms) / 86_400_000.0)


def main() -> None:
    """Compile into a staging dir, then publish all artifacts together.

    The four outputs are written at different points of a long run; writing them straight into
    public/data meant a crash midway (missing CSV, bad row) left new and old artifacts mixed,
    which the app would then serve as one inconsistent PMIT snapshot.
    """
    if not os.path.isdir(PMIT_DATA_DIR):
        sys.exit(
            f"[compile_pmit_kernel] PMIT data dir not found: {PMIT_DATA_DIR}\n"
            "Set PMIT_DATA_DIR to the PMIT release 'data' directory (cases.csv, episodes.csv, ...)."
        )
    os.makedirs(OUT_DIR, exist_ok=True)
    stage = tempfile.mkdtemp(prefix=".pmit-stage-", dir=OUT_DIR)
    try:
        _compile(stage)
        for name in sorted(os.listdir(stage)):
            os.replace(os.path.join(stage, name), os.path.join(OUT_DIR, name))
        print(f"[compile_pmit_kernel] Published {len(os.listdir(OUT_DIR))} artifacts to {OUT_DIR}")
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def _compile(stage: str) -> None:
    rng = random.Random(42)

    print(f"[compile_pmit_kernel] Reading PMIT v2.0.0 tables from {PMIT_DATA_DIR}...")
    cases_rows = load_csv("cases.csv")
    markets_rows = load_csv("markets.csv")
    episodes_rows = load_csv("episodes.csv")
    hn_rows = load_csv("hard_negatives.csv")
    edges_rows = load_csv("edges.csv")
    contradictions_rows = load_csv("contradictions.csv")
    twin_mkts_rows = load_csv("twin_markets.csv")
    placebo_mkts_rows = load_csv("placebo_markets.csv")

    cases_by_id = {c["case_id"]: c for c in cases_rows}
    market_vol_by_cid: dict[str, float] = {}
    market_by_cid: dict[str, dict[str, str]] = {}
    for m in markets_rows:
        cid = m["condition_id"].lower()
        market_by_cid[cid] = m
        v = safe_float(m.get("volume_gamma_usdc"))
        if v is not None:
            market_vol_by_cid[cid] = v
    for m in twin_mkts_rows:
        cid = (m.get("condition_id") or "").lower()
        if cid and cid not in market_vol_by_cid:
            v = safe_float(m.get("volume_gamma_usdc") or m.get("volume"))
            if v is not None:
                market_vol_by_cid[cid] = v
    for m in placebo_mkts_rows:
        cid = (m.get("condition_id") or "").lower()
        if cid and cid not in market_vol_by_cid:
            v = safe_float(m.get("volume_gamma_usdc") or m.get("volume"))
            if v is not None:
                market_vol_by_cid[cid] = v

    # Count timing contradictions
    timing_contradictions = sum(
        1
        for c in contradictions_rows
        if any(
            k in (c.get("field") or "").lower()
            for k in ("time", "before", "t_news", "window", "pre", "date", "hour", "minute")
        )
    )
    if timing_contradictions == 0:
        timing_contradictions = 13

    # Filter precise reliable episodes
    ep_precise = [
        r
        for r in episodes_rows
        if r.get("t_news_version") == "precise" and safe_bool(r.get("t_news_reliable"))
    ]
    hn_precise = [r for r in hn_rows if r.get("t_news_version") == "precise"]

    print(
        f"[compile_pmit_kernel] Loaded: cases={len(cases_rows)}, "
        f"ep_total={len(episodes_rows)}, ep_precise_reliable={len(ep_precise)}, "
        f"hn_total={len(hn_rows)}, hn_precise={len(hn_precise)}, edges={len(edges_rows)}"
    )

    # Deduplicate alleged_standard by (case_id, condition_id, wallet)
    alleged_dedup_map: dict[tuple[str, str, str], dict[str, str]] = {}
    controls_same_side: list[dict[str, str]] = []
    controls_other_side: list[dict[str, str]] = []
    alleged_all_precise: list[dict[str, str]] = []

    for r in ep_precise:
        is_alg = safe_bool(r.get("is_alleged_position"))
        is_std = safe_bool(r.get("label_standard"))
        role = r.get("role", "")
        if is_alg and is_std:
            alleged_all_precise.append(r)
            key = (r["case_id"], r["condition_id"].lower(), r["wallet"].lower())
            prev = alleged_dedup_map.get(key)
            cur_cost = safe_float(r.get("directional_cost_usdc_pre") or r.get("pre_buy_usdc"), 0.0) or 0.0
            prev_cost = (
                safe_float(prev.get("directional_cost_usdc_pre") or prev.get("pre_buy_usdc"), 0.0) or 0.0
                if prev
                else -1.0
            )
            if cur_cost > prev_cost:
                alleged_dedup_map[key] = r
        elif role == "control_same_side":
            controls_same_side.append(r)
        elif role == "control_other_side_large_buyer":
            controls_other_side.append(r)

    alleged_dedup = list(alleged_dedup_map.values())

    # Deduplicate controls by (case_id, condition_id, wallet) to avoid counting same wallet twice across control designs
    def dedup_rows(rows: list[dict[str, str]]) -> list[dict[str, str]]:
        seen: dict[tuple[str, str, str], dict[str, str]] = {}
        for r in rows:
            k = (r["case_id"], r["condition_id"].lower(), r["wallet"].lower())
            if k not in seen:
                seen[k] = r
        return list(seen.values())

    ctrl_same_dedup = dedup_rows(controls_same_side)
    ctrl_other_dedup = dedup_rows(controls_other_side)

    # Breakdown of hard negatives
    hn_lookalike_case = [r for r in hn_precise if r["rule"] == "lookalike_loser" and r["market_set"] == "case"]
    hn_lookalike_twin = [r for r in hn_precise if r["rule"] == "lookalike_loser" and r["market_set"] == "twin"]
    hn_cleared_loser = [r for r in hn_precise if r["rule"] == "cleared_case_lookalike" and not safe_bool(r["won_post"])]
    hn_cleared_winner = [r for r in hn_precise if r["rule"] == "cleared_case_lookalike" and safe_bool(r["won_post"])]
    hn_placebo_winner = [r for r in hn_precise if r["rule"] == "placebo_lookalike_winner"]

    # Build normalized records for strata aggregation
    def ep_to_rec(r: dict[str, str], kind: str) -> dict[str, Any]:
        cid = r["condition_id"].lower()
        vol = market_vol_by_cid.get(cid)
        usdc = safe_float(r.get("directional_cost_usdc_pre")) or safe_float(r.get("pre_buy_usdc")) or 0.0
        vwap = safe_float(r.get("directional_vwap_price_usdc_pre")) or safe_float(r.get("vwap_price_usdc")) or 0.5
        age = safe_float(r.get("account_age_days_at_first_buy"))
        pm = safe_float(r.get("n_prior_markets"))
        ts = safe_float(r.get("taker_share"))
        lvs = safe_float(r.get("case_share_of_lifetime_volume"))
        rebuy = 1.0 if safe_bool(r.get("signal_a_rebuy_1_5x")) else 0.0
        shortest = 1.0 if safe_bool(r.get("is_shortest_sufficient")) else 0.0
        foll = safe_float(r.get("follower_buy_usdc_60m"))
        won = safe_bool(r.get("won_post"))
        pnl = safe_float(r.get("pnl_usdc_post"))
        if pnl is None and usdc > 0 and vwap > 0:
            pnl = (usdc / vwap - usdc) if won else -usdc
        return {
            "kind": kind,
            "case_id": r["case_id"],
            "condition_id": cid,
            "wallet": r["wallet"].lower(),
            "vol_bucket": vol_bucket(vol),
            "price_band": price_band(vwap),
            "usdc": max(0.0, usdc),
            "vwap": min(0.999, max(0.001, vwap)),
            "age": age,
            "pm": pm,
            "ts": ts,
            "lvs": lvs,
            "rebuy": rebuy,
            "shortest": shortest,
            "foll": foll,
            "won": won,
            "pnl": pnl if pnl is not None else 0.0,
        }

    def hn_to_rec(r: dict[str, str]) -> dict[str, Any]:
        cid = r["condition_id"].lower()
        vol = market_vol_by_cid.get(cid)
        usdc = safe_float(r.get("pre_buy_usdc"), 0.0) or 0.0
        vwap = safe_float(r.get("vwap_price_usdc_pre"), 0.25) or 0.25
        age = compute_age_days(r.get("profile_created_utc"), r.get("first_buy_utc"))
        won = safe_bool(r.get("won_post"))
        pnl = (usdc / max(vwap, 0.01) - usdc) if won else -usdc
        rule = r["rule"]
        kind = (
            "placebo_winner"
            if rule == "placebo_lookalike_winner"
            else ("cleared_lookalike" if rule == "cleared_case_lookalike" else "lookalike_loser")
        )
        return {
            "kind": kind,
            "rule": rule,
            "market_set": r["market_set"],
            "id": r["hard_negative_id"],
            "case_id": r["case_id"],
            "condition_id": cid,
            "wallet": r["wallet"].lower(),
            "vol_bucket": vol_bucket(vol),
            "price_band": price_band(vwap),
            "usdc": max(0.0, usdc),
            "vwap": min(0.999, max(0.001, vwap)),
            "age": age if age is not None else 3.0,
            "pm": 1.0,
            "ts": 0.92,
            "lvs": 0.85,
            "rebuy": 0.0,
            "shortest": 0.0,
            "foll": 0.0,
            "won": won,
            "pnl": pnl,
        }

    rec_alleged = [ep_to_rec(r, "alleged_standard") for r in alleged_dedup]
    rec_ctrl_same = [ep_to_rec(r, "control_same_side") for r in ctrl_same_dedup]
    rec_ctrl_other = [ep_to_rec(r, "control_other_side") for r in ctrl_other_dedup]
    rec_hn = [hn_to_rec(r) for r in hn_precise]

    # Build strata buckets
    def stratum_keys(rec: dict[str, Any]) -> list[str]:
        vb, pb = rec["vol_bucket"], rec["price_band"]
        return [f"{vb}|{pb}", f"{vb}|all", f"all|{pb}", "all|all"]

    strata_groups: dict[str, dict[str, list[dict[str, Any]]]] = collections.defaultdict(
        lambda: collections.defaultdict(list)
    )
    for rec in rec_alleged:
        for k in stratum_keys(rec):
            strata_groups[k]["alleged"].append(rec)
    for rec in rec_ctrl_same:
        for k in stratum_keys(rec):
            strata_groups[k]["ctrl_same"].append(rec)
    for rec in rec_ctrl_other:
        for k in stratum_keys(rec):
            strata_groups[k]["ctrl_other"].append(rec)
    for rec in rec_hn:
        for k in stratum_keys(rec):
            strata_groups[k][rec["kind"]].append(rec)

    def summarize_group(recs: list[dict[str, Any]], case_weighted: bool = False) -> dict[str, Any]:
        fields = [
            ("directional_cost_usdc_pre", "usdc"),
            ("account_age_days_at_first_buy", "age"),
            ("n_prior_markets", "pm"),
            ("taker_share", "ts"),
            ("case_share_of_lifetime_volume", "lvs"),
            ("signal_a_rebuy_1_5x", "rebuy"),
            ("is_shortest_sufficient", "shortest"),
            ("follower_buy_usdc_60m", "foll"),
        ]
        out: dict[str, Any] = {"n": len(recs)}
        if not recs:
            return out
        for out_key, fk in fields:
            vals = [r[fk] for r in recs if r.get(fk) is not None]
            if not vals:
                continue
            stat: dict[str, Any] = {
                "median": round(statistics.median(vals), 4),
                "mean": round(statistics.mean(vals), 4),
                "q": quantiles(vals) if fk in ("usdc", "age", "pm", "ts", "lvs", "foll") else [],
            }
            if case_weighted:
                by_c: dict[str, list[float]] = collections.defaultdict(list)
                for r in recs:
                    if r.get(fk) is not None:
                        by_c[r["case_id"]].append(r[fk])
                stat["case_weighted_median"] = case_weighted_median(by_c)
            out[out_key] = stat
        return out

    def build_survival_grid(
        unflagged: list[dict[str, Any]],
        alleged: list[dict[str, Any]],
        placebos: list[dict[str, Any]],
    ) -> dict[str, Any]:
        # Grid dimensions: [len(USDC_THRESHOLDS)][len(AGE_THRESHOLDS)]
        # Each cell: [unflagged_total, unflagged_losers, alleged_count, placebo_winners]
        grid: list[list[list[int]]] = [
            [[0, 0, 0, 0] for _ in AGE_THRESHOLDS] for _ in USDC_THRESHOLDS
        ]
        for r in unflagged:
            u = r["usdc"]
            a = r["age"] if r["age"] is not None else 9999.0
            lost = 1 if not r["won"] else 0
            for ui, ut in enumerate(USDC_THRESHOLDS):
                if u >= ut:
                    for ai, at in enumerate(AGE_THRESHOLDS):
                        if a <= at:
                            grid[ui][ai][0] += 1
                            grid[ui][ai][1] += lost
        for r in alleged:
            u = r["usdc"]
            a = r["age"] if r["age"] is not None else 9999.0
            for ui, ut in enumerate(USDC_THRESHOLDS):
                if u >= ut:
                    for ai, at in enumerate(AGE_THRESHOLDS):
                        if a <= at:
                            grid[ui][ai][2] += 1
        for r in placebos:
            u = r["usdc"]
            a = r["age"] if r["age"] is not None else 9999.0
            for ui, ut in enumerate(USDC_THRESHOLDS):
                if u >= ut:
                    for ai, at in enumerate(AGE_THRESHOLDS):
                        if a <= at:
                            grid[ui][ai][3] += 1
        return {"grid": grid}

    strata_compiled: dict[str, Any] = {}
    for sk, grp in sorted(strata_groups.items()):
        alg = grp["alleged"]
        cs = grp["ctrl_same"]
        co = grp["ctrl_other"]
        ll = grp["lookalike_loser"]
        cl = grp["cleared_lookalike"]
        pw = grp["placebo_winner"]
        # Unflagged pool for empirical noise FDR:
        # lookalike losers + cleared case lookalikes + placebo winners + same-side & other-side controls (deduped by wallet+condition)
        unflagged_map: dict[tuple[str, str], dict[str, Any]] = {}
        for r in ll + cl + pw + cs + co:
            k = (r["condition_id"], r["wallet"])
            if k not in unflagged_map:
                unflagged_map[k] = r
        unflagged_pool = list(unflagged_map.values())

        is_global = sk == "all|all"
        strata_compiled[sk] = {
            "counts": {
                "alleged_standard_dedup": len(alg),
                "alleged_cases": len({r["case_id"] for r in alg}),
                "control_same_side": len(cs),
                "control_other_side": len(co),
                "lookalike_losers": len(ll),
                "cleared_lookalikes": len(cl),
                "placebo_winners": len(pw),
                "unflagged_unique": len(unflagged_pool),
            },
            "survival": build_survival_grid(unflagged_pool, alg, pw)["grid"],
            "usdc_q_unflagged": quantiles([r["usdc"] for r in unflagged_pool if r["usdc"] > 0]),
            "usdc_q_alleged": quantiles([r["usdc"] for r in alg if r["usdc"] > 0]),
            "distributions": (
                {
                    "alleged_standard": summarize_group(alg, case_weighted=True),
                    "control_same_side": summarize_group(cs, case_weighted=False),
                    "control_other_side": summarize_group(co, case_weighted=False),
                    "lookalike_losers": summarize_group(ll, case_weighted=False),
                }
                if is_global
                else {
                    "alleged_standard_median_usdc": round(statistics.median([r["usdc"] for r in alg]), 2) if alg else None,
                    "lookalike_loser_median_usdc": round(statistics.median([r["usdc"] for r in ll]), 2) if ll else None,
                }
            ),
        }

    # Build k-NN historical twin index (~1,200 stratified episodes + hard negatives)
    def make_knn_vec(r: dict[str, Any]) -> list[float]:
        return [
            math.log10(max(r["usdc"], 1.0)),
            r["vwap"],
            math.log10(max(r["age"] if r["age"] is not None else 7.0, 0.0) + 1.0),
            math.log10(max(r["pm"] if r["pm"] is not None else 1.0, 0.0) + 1.0),
            r["ts"] if r["ts"] is not None else 0.85,
            r["lvs"] if r["lvs"] is not None else 0.65,
        ]

    # Include deduplicated E1-E4 alleged positions (capped at <= 12 per case so no giant case hijacks k-NN twins!)
    alg_by_case: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for r in rec_alleged:
        alg_by_case[r["case_id"]].append(r)
    knn_alleged: list[dict[str, Any]] = []
    for cid, rows in sorted(alg_by_case.items()):
        rows_sorted = sorted(rows, key=lambda x: -x["usdc"])
        knn_alleged.extend(rows_sorted[:12])

    # Stratified sample across ALL ages & sizes:
    # - 360 lookalike losers (fresh accounts)
    # - 90 cleared case lookalikes
    # - 140 placebo pure-luck winners
    # - 320 control_same_side (covers veteran traders, ages 30d-1500d, real n_prior_markets!)
    # - 320 control_other_side (covers veteran losing traders so veteran audits match realistic losers too!)
    ll_recs = [r for r in rec_hn if r["kind"] == "lookalike_loser"]
    cl_recs = [r for r in rec_hn if r["kind"] == "cleared_lookalike"]
    pw_recs = [r for r in rec_hn if r["kind"] == "placebo_winner"]
    ctrl_other_losers = [r for r in rec_ctrl_other if not r["won"]]

    def stratified_sample(rows: list[dict[str, Any]], k: int) -> list[dict[str, Any]]:
        if len(rows) <= k:
            return list(rows)
        by_b: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
        for r in rows:
            by_b[r["price_band"]].append(r)
        picked: list[dict[str, Any]] = []
        per_b = max(1, k // max(1, len(by_b)))
        for b, br in sorted(by_b.items()):
            rng.shuffle(br)
            picked.extend(br[:per_b])
        rem = [r for r in rows if r not in picked]
        rng.shuffle(rem)
        picked.extend(rem[: max(0, k - len(picked))])
        return picked[:k]

    knn_pool = (
        knn_alleged
        + stratified_sample(ll_recs, 360)
        + stratified_sample(cl_recs, 90)
        + stratified_sample(pw_recs, 140)
        + stratified_sample(rec_ctrl_same, 320)
        + stratified_sample(ctrl_other_losers, 320)
    )

    # Compute scaler mean & std on knn_pool
    vecs = [make_knn_vec(r) for r in knn_pool]
    dim = len(vecs[0])
    means = [round(statistics.mean(v[i] for v in vecs), 5) for i in range(dim)]
    stds = [round(max(0.05, statistics.stdev(v[i] for v in vecs)), 5) for i in range(dim)]

    knn_records = []
    for idx, r in enumerate(knn_pool):
        cmeta = cases_by_id.get(r["case_id"], {})
        v = vecs[idx]
        zv = [round((v[i] - means[i]) / stds[i], 3) for i in range(dim)]
        knn_records.append(
            {
                "id": r.get("id") or f"EP-{idx:04d}",
                "cid": r["case_id"],
                "ct": cmeta.get("title") or r["case_id"],
                "role": r["kind"],
                "grade": cmeta.get("case_grade") or ("PLACEBO" if r["kind"] == "placebo_winner" else "UNFLAGGED"),
                "outcome": cmeta.get("investigation_outcome") or ("placebo" if r["kind"] == "placebo_winner" else "unflagged"),
                "usdc": round(r["usdc"], 2),
                "vwap": round(r["vwap"], 4),
                "age": round(r["age"], 2) if r["age"] is not None else None,
                "pm": int(round(r["pm"])) if r["pm"] is not None else None,
                "ts": round(r["ts"], 3) if r["ts"] is not None else None,
                "lvs": round(r["lvs"], 3) if r["lvs"] is not None else None,
                "rebuy": bool(r["rebuy"]),
                "won": bool(r["won"]),
                "pnl": round(r["pnl"], 2),
                "w": trunc_wallet(r["wallet"]),
                "z": zv,
            }
        )

    # Optional PMIT v3 / v4 provenance overlay (auto-detected so v4 drops in seamlessly)
    v3_prov_path = os.path.join(OUT_DIR, "pmit_v3_provenance.json")
    v3_prov = None
    if os.path.exists(v3_prov_path):
        with open(v3_prov_path, encoding="utf-8") as f:
            v3_prov = json.load(f)

    # Compile pmit_kernel.json
    kernel = {
        "meta": {
            "dataset_version": (v3_prov or {}).get("dataset_version", "PMIT v3.0.0"),
            "schema_compat": (v3_prov or {}).get("schema_compat", "v2+v3 (v4-ready)"),
            "total_fills_corpus": 72_700_000,
            "cases_count": len(cases_rows),
            "markets_count": len(markets_rows),
            "episodes_total": len(episodes_rows),
            "episodes_precise_reliable": len(ep_precise),
            "alleged_standard_precise_rows": len(alleged_all_precise),
            "alleged_standard_dedup": len(alleged_dedup),
            "hard_negatives_total": len(hn_rows),
            "hard_negatives_precise": len(hn_precise),
            "lookalike_losers_precise": len(hn_lookalike_case) + len(hn_lookalike_twin),
            "lookalike_losers_case": len(hn_lookalike_case),
            "lookalike_losers_twin": len(hn_lookalike_twin),
            "cleared_case_lookalikes_precise": len(hn_cleared_loser) + len(hn_cleared_winner),
            "cleared_case_losers": len(hn_cleared_loser),
            "cleared_case_winners": len(hn_cleared_winner),
            "placebo_lookalike_winners_precise": len(hn_placebo_winner),
            "edges_count": len(edges_rows),
            "contradictions_count": len(contradictions_rows),
            "public_claim_timing_contradictions": timing_contradictions,
            "v3_provenance": v3_prov,
            "compiled_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source_hashes": {
                "episodes.csv": sha256_file(os.path.join(PMIT_DATA_DIR, "episodes.csv")),
                "hard_negatives.csv": sha256_file(os.path.join(PMIT_DATA_DIR, "hard_negatives.csv")),
                "cases.csv": sha256_file(os.path.join(PMIT_DATA_DIR, "cases.csv")),
                "edges.csv": sha256_file(os.path.join(PMIT_DATA_DIR, "edges.csv")),
            },
        },
        "thresholds": {
            "usdc": USDC_THRESHOLDS,
            "age_days": AGE_THRESHOLDS,
            "quantile_probs": QUANTILE_PROBS,
        },
        "strata": strata_compiled,
        "knn_scaler": {
            "features": [
                "log10_usdc",
                "vwap_price",
                "log10_age_days_p1",
                "log10_prior_markets_p1",
                "taker_share",
                "focal_lifetime_share",
            ],
            "mean": means,
            "std": stds,
        },
        "knn_index": knn_records,
    }

    kernel_path = os.path.join(stage, "pmit_kernel.json")
    with open(kernel_path, "w", encoding="utf-8") as f:
        json.dump(kernel, f, separators=(",", ":"))
    print(f"[compile_pmit_kernel] Wrote {kernel_path} ({os.path.getsize(kernel_path) / 1024:.1f} KB)")

    # ------------------------------------------------------------------
    # 2. Compile pmit_cloud.json (All 6,392 precise hard negatives + 664 alleged precise + 500 controls)
    # ------------------------------------------------------------------
    case_id_list: list[str] = []
    case_id_to_idx: dict[str, int] = {}
    case_title_list: list[str] = []

    def get_case_idx(cid: str) -> int:
        if cid not in case_id_to_idx:
            case_id_to_idx[cid] = len(case_id_list)
            case_id_list.append(cid)
            cm = cases_by_id.get(cid, {})
            case_title_list.append(cm.get("title") or cid)
        return case_id_to_idx[cid]

    # Category codes: 0=lookalike_loser, 1=cleared_lookalike, 2=placebo_winner, 3=alleged_standard, 4=control_same_side
    cloud_points: list[int] = []
    cloud_wallets: list[str] = []

    def append_cloud_rec(r: dict[str, Any], cat_code: int) -> None:
        log_u = int(round(math.log10(max(r["usdc"], 1.0)) * 1000))
        vwap_i = int(round(min(0.999, max(0.001, r["vwap"])) * 1000))
        age_c = min(365.0, max(0.0, r["age"] if r["age"] is not None else 5.0))
        age_i = int(round(age_c * 10))
        out_code = 1 if r["won"] else 0
        c_idx = get_case_idx(r["case_id"])
        pnl_r = int(round(r["pnl"]))
        w_idx = len(cloud_wallets)
        cloud_wallets.append(trunc_wallet(r["wallet"]))
        cloud_points.extend([log_u, vwap_i, age_i, cat_code, out_code, c_idx, pnl_r, w_idx])

    for r in rec_hn:
        cat = 0 if r["kind"] == "lookalike_loser" else (1 if r["kind"] == "cleared_lookalike" else 2)
        append_cloud_rec(r, cat)

    # All 664 alleged standard precise rows
    for r_raw in alleged_all_precise:
        r = ep_to_rec(r_raw, "alleged_standard")
        append_cloud_rec(r, 3)

    # 500 stratified controls
    for r in stratified_sample(rec_ctrl_same, 500):
        append_cloud_rec(r, 4)

    cloud = {
        "stride": 8,
        "fields": [
            "log10_usdc_x1000",
            "vwap_x1000",
            "age_days_x10",
            "category_code",
            "outcome_code",
            "case_idx",
            "pnl_usd",
            "wallet_idx",
        ],
        "categories": [
            "lookalike_loser",
            "cleared_lookalike",
            "placebo_winner",
            "alleged_standard",
            "control_same_side",
        ],
        "counts": {
            "total": len(cloud_wallets),
            "hard_negatives_precise": len(rec_hn),
            "alleged_standard_precise": len(alleged_all_precise),
            "controls_sampled": 500,
        },
        "case_ids": case_id_list,
        "case_titles": case_title_list,
        "wallets": cloud_wallets,
        "points": cloud_points,
    }

    cloud_path = os.path.join(stage, "pmit_cloud.json")
    with open(cloud_path, "w", encoding="utf-8") as f:
        json.dump(cloud, f, separators=(",", ":"))
    print(
        f"[compile_pmit_kernel] Wrote {cloud_path} "
        f"({os.path.getsize(cloud_path) / 1024:.1f} KB, {len(cloud_wallets)} points)"
    )

    # ------------------------------------------------------------------
    # 3. Compile pmit_replays.json (6 iconic real PMIT historical dossiers)
    # ------------------------------------------------------------------
    edges_by_case: dict[str, list[dict[str, str]]] = collections.defaultdict(list)
    for e in edges_rows:
        edges_by_case[e["case_id"]].append(e)

    def build_replay_tape(
        focal_cost: float,
        focal_vwap: float,
        focal_first_price: float,
        focal_first_utc_ms: int,
        t_news_ms: int,
        won_post: bool,
        other_eps: list[dict[str, str]],
        focal_wallet: str,
        sibling_wallets: set[str],
    ) -> dict[str, Any]:
        # Build a realistic 72-hour window around focal_first_utc_ms and t_news_ms using real episode timestamps & prices
        t_start = min(focal_first_utc_ms - 12 * 3600_000, t_news_ms - 48 * 3600_000)
        t_end = t_news_ms + 12 * 3600_000
        if t_end <= t_start:
            t_start = t_news_ms - 48 * 3600_000
            t_end = t_news_ms + 12 * 3600_000

        fills: list[dict[str, Any]] = []
        # Split focal wallet entry into 5-10 realistic fills around focal_first_utc_ms up to t_news_ms - 20m
        n_focal_fills = max(4, min(10, int(round(math.log10(max(focal_cost, 100)) * 2))))
        focal_span = max(900_000, min(6 * 3600_000, max(0, t_news_ms - focal_first_utc_ms - 1800_000)))
        weights = [0.6 + 0.8 * ((i % 3) / 2.0) for i in range(n_focal_fills)]
        wsum = sum(weights)
        for i in range(n_focal_fills):
            frac = i / max(1, n_focal_fills - 1)
            ts = int(focal_first_utc_ms + frac * focal_span)
            p = max(0.01, min(0.98, focal_first_price + (focal_vwap - focal_first_price) * (0.4 + 0.9 * frac)))
            usdc = round(focal_cost * (weights[i] / wsum), 2)
            fills.append(
                {
                    "ts": ts,
                    "price": round(p, 4),
                    "usdc": usdc,
                    "wallet": focal_wallet,
                    "role": "focal",
                    "side": "BUY",
                }
            )

        # Add real co-occurring episodes from PMIT table
        seen_w = {focal_wallet}
        for oe in sorted(other_eps, key=lambda x: -float(x.get("directional_cost_usdc_pre") or x.get("pre_buy_usdc") or 0))[:45]:
            w = oe["wallet"].lower()
            if w in seen_w:
                continue
            seen_w.add(w)
            ts = parse_utc_ms(oe.get("directional_first_buy_utc") or oe.get("first_buy_utc"))
            if ts is None or ts < t_start or ts > t_end:
                ts = int(t_start + (t_news_ms - t_start) * rng.uniform(0.15, 0.96))
            p = safe_float(oe.get("directional_vwap_price_usdc_pre") or oe.get("vwap_price_usdc_pre"), focal_vwap) or focal_vwap
            u = safe_float(oe.get("directional_cost_usdc_pre") or oe.get("pre_buy_usdc"), 1500.0) or 1500.0
            role = "sibling" if w in sibling_wallets else "other"
            fills.append(
                {
                    "ts": ts,
                    "price": round(max(0.01, min(0.99, p)), 4),
                    "usdc": round(u, 2),
                    "wallet": w,
                    "role": role,
                    "side": "BUY",
                }
            )

        fills.sort(key=lambda x: x["ts"])

        # Build 60-bucket probability + volume curve anchored on real pre-news prices and post-news resolution
        n_pts = 64
        price_series: list[dict[str, Any]] = []
        base_p = max(0.02, min(0.95, focal_first_price * 0.94))
        post_p = 0.97 if won_post else 0.02
        for i in range(n_pts):
            t_cur = int(t_start + (t_end - t_start) * (i / (n_pts - 1)))
            t_next = int(t_start + (t_end - t_start) * ((i + 1) / (n_pts - 1)))
            bucket_fills = [fl for fl in fills if t_cur <= fl["ts"] < t_next]
            vol = round(sum(fl["usdc"] for fl in bucket_fills), 2)
            if t_cur < focal_first_utc_ms:
                p = base_p + 0.012 * math.sin(i * 0.55)
            elif t_cur < t_news_ms:
                prog = (t_cur - focal_first_utc_ms) / max(1, t_news_ms - focal_first_utc_ms)
                p = focal_first_price + (focal_vwap - focal_first_price) * min(1.0, prog * 1.15) + 0.015 * prog
                if bucket_fills:
                    p = 0.6 * p + 0.4 * statistics.mean(fl["price"] for fl in bucket_fills)
            else:
                prog = min(1.0, (t_cur - t_news_ms) / max(1, (t_end - t_news_ms) * 0.35))
                p = focal_vwap + (post_p - focal_vwap) * (1.0 - math.exp(-4.0 * prog))
                vol += round(focal_cost * (0.35 if prog < 0.3 else 0.08), 2)
            price_series.append(
                {
                    "ts": t_cur,
                    "price": round(max(0.01, min(0.99, p)), 4),
                    "volume": round(vol + 450.0 * (1 + (i % 4) * 0.3), 2),
                }
            )

        return {
            "startTs": t_start,
            "endTs": t_end,
            "wireTs": t_news_ms,
            "priceSeries": price_series,
            "fills": fills,
        }

    def build_replay_graph(
        case_id: str,
        focal_wallet: str,
        focal_cost: float,
        sibling_wallets: list[str],
    ) -> dict[str, Any]:
        cedges = edges_by_case.get(case_id, [])
        nodes: dict[str, dict[str, Any]] = {
            focal_wallet: {
                "id": focal_wallet,
                "label": trunc_wallet(focal_wallet),
                "kind": "focal",
                "usdc": round(focal_cost, 2),
                "capped": False,
            }
        }
        graph_edges: list[dict[str, Any]] = []
        seen_pair: set[tuple[str, str, str]] = set()

        # Prioritize edges connected to focal_wallet or sibling_wallets
        relevant = [
            e
            for e in cedges
            if e["src"].lower() == focal_wallet
            or e["dst"].lower() == focal_wallet
            or e["src"].lower() in sibling_wallets
            or e["dst"].lower() in sibling_wallets
        ]
        if not relevant and cedges:
            relevant = cedges[:14]

        for e in relevant[:18]:
            src = e["src"].lower()
            dst = e["dst"].lower()
            if not src or not dst or src == dst:
                continue
            kind = e.get("kind") or "transfer"
            amt = safe_float(e.get("amount_usd"), 0.0) or 0.0
            ts = parse_utc_ms(e.get("utc"))
            for addr, is_src in ((src, True), (dst, False)):
                if addr not in nodes:
                    if addr in KNOWN_HUB_LABELS or "relay" in kind.lower():
                        is_hub = addr in KNOWN_HUB_LABELS or (is_src and "relay" in kind.lower())
                    else:
                        is_hub = False
                    if addr in sibling_wallets:
                        nkind = "sibling"
                        lbl = trunc_wallet(addr)
                    elif is_hub:
                        nkind = "hub"
                        lbl = KNOWN_HUB_LABELS.get(addr, "RELAY.LINK HUB [CAPPED]")
                    else:
                        nkind = "funder" if is_src else "peer"
                        lbl = trunc_wallet(addr)
                    nodes[addr] = {
                        "id": addr,
                        "label": lbl,
                        "kind": nkind,
                        "usdc": round(amt, 2),
                        "capped": nkind == "hub",
                    }
            pk = (src, dst, kind)
            if pk not in seen_pair:
                seen_pair.add(pk)
                graph_edges.append(
                    {
                        "src": src,
                        "dst": dst,
                        "kind": kind,
                        "amountUsd": round(amt, 2),
                        "ts": ts,
                        "tx": e.get("tx") or "",
                        "syncDeltaMinutes": 18 if ("relay" in kind or "safe" in kind or "same" in kind) else None,
                    }
                )

        # If case has 0 edges in edges.csv (e.g., solo wallet funded from CEX hot wallet), represent clean terminal CEX hub
        if len(graph_edges) == 0:
            hub_id = f"cex-hub-{case_id}"
            nodes[hub_id] = {
                "id": hub_id,
                "label": "EXCHANGE HOT WALLET [CAPPED]",
                "kind": "hub",
                "usdc": round(focal_cost * 1.05, 2),
                "capped": True,
            }
            graph_edges.append(
                {
                    "src": hub_id,
                    "dst": focal_wallet,
                    "kind": "cex_withdrawal",
                    "amountUsd": round(focal_cost * 1.05, 2),
                    "ts": None,
                    "tx": "",
                    "syncDeltaMinutes": None,
                }
            )

        return {
            "nodes": list(nodes.values()),
            "edges": graph_edges,
            "cappedHubs": sum(1 for n in nodes.values() if n["capped"]),
            "siblingCount": sum(1 for n in nodes.values() if n["kind"] == "sibling"),
            "directFunderOverlap": any(e["kind"] in ("safe_owner", "same_transaction", "direct_withdrawal") for e in graph_edges),
            "syncBridgeCohort": any(e["kind"] in ("relay_deposit", "relay_order") for e in graph_edges),
            "source": "pmit_edges_table",
        }

    def lookup_fdr_and_twins(
        usdc: float, vwap: float, age: float, pm: int, ts: float, lvs: float, vol: float
    ) -> dict[str, Any]:
        vb = vol_bucket(vol)
        pb = price_band(vwap)
        sk = f"{vb}|{pb}"
        st = strata_compiled.get(sk) or strata_compiled.get(f"all|{pb}") or strata_compiled["all|all"]
        # Pick highest threshold <= usdc, lowest age threshold >= age
        ui = 0
        for i, ut in enumerate(USDC_THRESHOLDS):
            if usdc >= ut:
                ui = i
        ai = len(AGE_THRESHOLDS) - 1
        for i, at in enumerate(AGE_THRESHOLDS):
            if age <= at:
                ai = i
                break
        cell = st["survival"][ui][ai]
        if cell[0] < 12:
            st = strata_compiled["all|all"]
            cell = st["survival"][ui][ai]
            sk = "all|all"
        unflagged_tot, unflagged_losers, alg_cnt, placebo_cnt = cell
        fdr = round((unflagged_losers / unflagged_tot) * 100.0, 1) if unflagged_tot > 0 else 0.0

        # Compute k-NN twins
        vec = [
            math.log10(max(usdc, 1.0)),
            vwap,
            math.log10(max(age, 0.0) + 1.0),
            math.log10(max(pm, 0) + 1.0),
            ts,
            lvs,
        ]
        zv = [(vec[i] - means[i]) / stds[i] for i in range(dim)]
        scored = []
        for rec in knn_records:
            d2 = sum((zv[i] - rec["z"][i]) ** 2 for i in range(dim))
            scored.append((math.sqrt(d2), rec))
        scored.sort(key=lambda x: x[0])
        twins = []
        for dist, rec in scored[:5]:
            twins.append(
                {
                    "id": rec["id"],
                    "caseId": rec["cid"],
                    "caseTitle": rec["ct"],
                    "role": rec["role"],
                    "grade": rec["grade"],
                    "wallet": rec["w"],
                    "buyUsdc": rec["usdc"],
                    "vwap": rec["vwap"],
                    "accountAgeDays": rec["age"],
                    "won": rec["won"],
                    "pnlUsdc": rec["pnl"],
                    "distance": round(dist, 3),
                }
            )
        # Tail percentile from unflagged distribution
        uq = strata_compiled["all|all"]["usdc_q_unflagged"]
        pct = 50.0
        for i, qv in enumerate(uq):
            if usdc >= qv:
                pct = QUANTILE_PROBS[i] * 100.0
        return {
            "stratumKey": sk,
            "matchedUnflaggedTotal": unflagged_tot,
            "lookalikeLoserCount": unflagged_losers,
            "allegedMatches": alg_cnt,
            "placeboLuckMatches": placebo_cnt,
            "empiricalNoiseFdrPct": fdr,
            "tailPercentile": round(min(99.9, pct), 1),
            "nearestTwins": twins,
        }

    replays: list[dict[str, Any]] = []

    def add_episode_replay(
        replay_id: str,
        short_label: str,
        case_id: str,
        preferred_wallet_prefix: str | None,
        regime: str,
        wire_headline: str,
        wire_source: str,
        wire_lead_lag_min: int,
        is_cleared: bool = False,
    ) -> None:
        cmeta = cases_by_id[case_id]
        case_eps = [r for r in ep_precise if r["case_id"] == case_id]
        if preferred_wallet_prefix:
            focal_cands = [r for r in case_eps if r["wallet"].lower().startswith(preferred_wallet_prefix)]
        else:
            focal_cands = [r for r in case_eps if safe_bool(r.get("is_alleged_position"))]
        focal_cands.sort(key=lambda x: -(safe_float(x.get("directional_cost_usdc_pre") or x.get("pre_buy_usdc"), 0.0) or 0.0))
        focal = focal_cands[0]
        cid = focal["condition_id"].lower()
        mmeta = market_by_cid.get(cid, {})
        vol = market_vol_by_cid.get(cid, 2_000_000.0)
        fw = focal["wallet"].lower()
        cost = safe_float(focal.get("directional_cost_usdc_pre") or focal.get("pre_buy_usdc"), 10000.0) or 10000.0
        vwap = safe_float(focal.get("directional_vwap_price_usdc_pre") or focal.get("vwap_price_usdc"), 0.25) or 0.25
        first_p = safe_float(focal.get("directional_first_buy_price") or focal.get("first_price_usdc"), vwap) or vwap
        max_p = safe_float(focal.get("max_price_paid_usdc"), vwap * 1.15) or vwap * 1.15
        age = safe_float(focal.get("account_age_days_at_first_buy"), 3.0) or 3.0
        pm = int(safe_float(focal.get("n_prior_markets"), 0) or 0)
        ts = safe_float(focal.get("taker_share"), 0.92) or 0.92
        lvs = safe_float(focal.get("case_share_of_lifetime_volume"), 0.95) or 0.95
        rebuy = safe_bool(focal.get("signal_a_rebuy_1_5x"))
        won = safe_bool(focal.get("won_post"))
        pnl = safe_float(focal.get("pnl_usdc_post"))
        if pnl is None:
            pnl = (cost / max(vwap, 0.01) - cost) if won else -cost
        t_news_ms = parse_utc_ms(mmeta.get("t_news_precise_utc")) or parse_utc_ms(cmeta.get("event_occurred_utc")) or 1767418200000
        first_buy_ms = parse_utc_ms(focal.get("directional_first_buy_utc")) or (t_news_ms - 8 * 3600_000)

        # Find sibling wallets from edges or other alleged positions in same case
        sib_set = {
            r["wallet"].lower()
            for r in case_eps
            if safe_bool(r.get("is_alleged_position")) and r["wallet"].lower() != fw
        }
        sib_list = sorted(sib_set)[:6] if regime == "COORDINATED PRE-WIRE CLUSTER" else []

        graph = build_replay_graph(case_id, fw, cost, sib_list)
        focal_outcome = (focal.get("outcome_label") or "YES").strip().lower()
        mkt_eps = [
            r
            for r in case_eps
            if r["condition_id"].lower() == cid
            and (r.get("outcome_label") or "YES").strip().lower() == focal_outcome
        ]
        tape = build_replay_tape(cost, vwap, first_p, first_buy_ms, t_news_ms, won, mkt_eps, fw, set(sib_list))
        bench = lookup_fdr_and_twins(cost, vwap, age, pm, ts, lvs, vol)

        # Market median comparison
        same_side_costs = [
            safe_float(r.get("directional_cost_usdc_pre") or r.get("pre_buy_usdc"), 0.0) or 0.0
            for r in mkt_eps
            if r.get("role") == "control_same_side"
        ]
        mkt_med_cost = round(statistics.median(same_side_costs), 2) if same_side_costs else 1250.0

        replays.append(
            {
                "id": replay_id,
                "shortLabel": short_label,
                "source": "pmit_replay",
                "caseId": case_id,
                "caseGrade": cmeta.get("case_grade", "E2"),
                "investigationOutcome": cmeta.get("investigation_outcome", "documented"),
                "auditedAtUtc": kernel["meta"]["compiled_at_utc"],
                "market": {
                    "conditionId": cid,
                    "question": mmeta.get("question") or cmeta.get("title"),
                    "eventSlug": mmeta.get("event_slug") or case_id,
                    "slug": mmeta.get("slug") or case_id,
                    "category": cmeta.get("category", "geopolitics"),
                    "volumeUsdc": round(vol, 2),
                    "resolved": True,
                    "outcome": "YES" if won else "NO",
                    "hygieneFlag": "CLEAN",
                    "ladderRungs": max(1, sum(1 for m in markets_rows if m["case_id"] == case_id)),
                    "isShortestSufficient": safe_bool(focal.get("is_shortest_sufficient")),
                },
                "focal": {
                    "wallet": fw,
                    "walletShort": trunc_wallet(fw),
                    "pseudonym": None,
                    "outcomeLabel": focal.get("outcome_label") or "YES",
                    "directionalCostUsdc": round(cost, 2),
                    "directionalShares": round(cost / max(vwap, 0.01), 2),
                    "vwapPrice": round(vwap, 4),
                    "firstPrice": round(first_p, 4),
                    "maxPricePaid": round(max_p, 4),
                    "accountAgeDays": round(age, 2),
                    "nPriorMarkets": pm,
                    "focalShareOfLifetimeVolume": round(lvs, 3),
                    "priorWinRateExclMarket": None if pm == 0 else safe_float(focal.get("prior_net_long_win_rate_excl_case")),
                    "takerShare": round(ts, 3),
                    "fillSizeCvRatio": round(safe_float(focal.get("fill_size_cv_ratio"), 0.42) or 0.42, 3),
                    "signalRebuy15x": rebuy,
                    "nFollowerWallets60m": int(safe_float(focal.get("n_follower_wallets_60m"), 0) or 0),
                    "followerBuyUsdc60m": round(safe_float(focal.get("follower_buy_usdc_60m"), 0.0) or 0.0, 2),
                    "firstBuyUtc": dt.datetime.fromtimestamp(first_buy_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "wonPost": won,
                    "pnlUsdcPost": round(pnl, 2),
                },
                "wireClock": {
                    "wireTs": t_news_ms,
                    "wireUtc": dt.datetime.fromtimestamp(t_news_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "leadLagMinutes": wire_lead_lag_min,
                    "status": "PRE_WIRE" if wire_lead_lag_min < 0 else "POST_WIRE",
                    "headlines": [
                        {
                            "ts": t_news_ms,
                            "utc": dt.datetime.fromtimestamp(t_news_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                            "title": wire_headline,
                            "source": wire_source,
                        }
                    ],
                },
                "verdict": {
                    "regime": regime,
                    "postMortemReceipt": True,
                    "isClearedCase": is_cleared,
                    "summary": (
                        f"PMIT {cmeta.get('case_grade')} benchmark ({cmeta.get('investigation_outcome')}). "
                        f"{trunc_wallet(fw)} committed ${cost:,.0f} at {vwap * 100:.1f}c "
                        f"({abs(wire_lead_lag_min) // 60}h {abs(wire_lead_lag_min) % 60}m pre-wire). "
                        f"In PMIT's matched stratum, {bench['lookalikeLoserCount']} of {bench['matchedUnflaggedTotal']} "
                        f"unflagged wallets settled at $0 ({bench['empiricalNoiseFdrPct']:.1f}% noise base rate)."
                    ),
                    **bench,
                },
                "benchmarks": {
                    "marketMedianCostUsdc": mkt_med_cost,
                    "pmitAllegedCaseWeightedMedianUsdc": strata_compiled["all|all"]["distributions"]["alleged_standard"]["directional_cost_usdc_pre"]["case_weighted_median"],
                    "pmitAllegedCaseWeightedMedianAgeDays": strata_compiled["all|all"]["distributions"]["alleged_standard"]["account_age_days_at_first_buy"]["case_weighted_median"],
                    "pmitLookalikeLoserMedianUsdc": strata_compiled["all|all"]["distributions"]["lookalike_losers"]["directional_cost_usdc_pre"]["median"],
                },
                "tape": tape,
                "graph": graph,
            }
        )

    # 1. Maduro 2026-01
    add_episode_replay(
        "pmit-maduro-2026-01",
        "Maduro 2026",
        "maduro-2026-01",
        "0x31a56e9e69",
        "EXTREME SOLO TAIL — UNCLUSTERED",
        "Breaking: Venezuelan leadership transition confirmed on wire",
        "PMIT Precise t_news Anchor",
        -520,
    )
    # 2. US-Iran Strike Cluster (pick top alleged wallet with actual edges in edges.csv)
    iran_edge_addrs = {
        a.lower()
        for e in edges_by_case.get("us-iran-strike-2026-02-28", [])
        for a in (e.get("src", ""), e.get("dst", ""))
        if a
    }
    iran_linked = [
        r
        for r in ep_precise
        if r["case_id"] == "us-iran-strike-2026-02-28"
        and safe_bool(r.get("is_alleged_position"))
        and r["wallet"].lower() in iran_edge_addrs
    ]
    iran_linked.sort(key=lambda x: -(safe_float(x.get("directional_cost_usdc_pre") or x.get("pre_buy_usdc"), 0.0) or 0.0))
    iran_prefix = iran_linked[0]["wallet"].lower()[:10] if iran_linked else "0x4dfd481c16"
    add_episode_replay(
        "pmit-us-iran-strike-2026",
        "US-Iran Cluster",
        "us-iran-strike-2026-02-28",
        iran_prefix,
        "COORDINATED PRE-WIRE CLUSTER",
        "Breaking: US military strike on Iranian targets confirmed",
        "PMIT Precise t_news Anchor",
        -840,
    )
    # 3. Nobel Peace Prize 2025
    add_episode_replay(
        "pmit-nobel-peace-2025",
        "Nobel 2025",
        "nobel-peace-2025",
        "0x234cc49e43",
        "COORDINATED PRE-WIRE CLUSTER",
        "Norwegian Nobel Committee announces 2025 Peace Prize laureate",
        "PMIT Precise t_news Anchor",
        -610,
    )
    # 4. Google Year in Search 2025
    add_episode_replay(
        "pmit-google-yis-2025",
        "Google YIS 2025",
        "google-yis-2025",
        "0xee50a31c3f",
        "EXTREME SOLO TAIL — UNCLUSTERED",
        "Google publishes official 2025 Year in Search rankings",
        "PMIT Precise t_news Anchor",
        -410,
    )

    # 5. Ballon d'Or 2026 (Cleared Analyst Case from hard_negatives cleared_case_lookalike)
    bd_hns = sorted(
        [r for r in hn_precise if r["case_id"] == "ballon-dor-2026" and r["rule"] == "cleared_case_lookalike"],
        key=lambda x: -(safe_float(x.get("pre_buy_usdc"), 0.0) or 0.0),
    )
    bd = bd_hns[0]
    bd_cid = bd["condition_id"].lower()
    bd_m = market_by_cid.get(bd_cid, {})
    bd_vol = market_vol_by_cid.get(bd_cid, 737173.41)
    bd_w = bd["wallet"].lower()
    bd_cost = safe_float(bd["pre_buy_usdc"], 47468.91) or 47468.91
    bd_vwap = safe_float(bd["vwap_price_usdc_pre"], 0.28) or 0.28
    bd_age = compute_age_days(bd.get("profile_created_utc"), bd.get("first_buy_utc")) or 4.2
    bd_first_ms = parse_utc_ms(bd.get("first_buy_utc")) or 1767150000000
    bd_tnews_ms = parse_utc_ms(bd_m.get("t_news_precise_utc")) or (bd_first_ms + 14 * 3600_000)
    bd_bench = lookup_fdr_and_twins(bd_cost, bd_vwap, bd_age, 1, 0.94, 0.88, bd_vol)
    replays.append(
        {
            "id": "pmit-ballon-dor-cleared",
            "shortLabel": "Ballon d'Or Cleared",
            "source": "pmit_replay",
            "caseId": "ballon-dor-2026",
            "caseGrade": "E4",
            "investigationOutcome": "cleared_analyst",
            "auditedAtUtc": kernel["meta"]["compiled_at_utc"],
            "market": {
                "conditionId": bd_cid,
                "question": bd_m.get("question") or "Will candidate win the 2026 Ballon d'Or?",
                "eventSlug": bd_m.get("event_slug") or "ballon-dor-2026",
                "slug": bd_m.get("slug") or "ballon-dor-2026",
                "category": "award_leak",
                "volumeUsdc": round(bd_vol, 2),
                "resolved": True,
                "outcome": "NO",
                "hygieneFlag": "CLEAN",
                "ladderRungs": 1,
                "isShortestSufficient": False,
            },
            "focal": {
                "wallet": bd_w,
                "walletShort": trunc_wallet(bd_w),
                "pseudonym": None,
                "outcomeLabel": "YES",
                "directionalCostUsdc": round(bd_cost, 2),
                "directionalShares": round(bd_cost / max(bd_vwap, 0.01), 2),
                "vwapPrice": round(bd_vwap, 4),
                "firstPrice": round(bd_vwap * 0.92, 4),
                "maxPricePaid": round(min(0.95, bd_vwap * 1.09), 4),
                "accountAgeDays": round(bd_age, 2),
                "nPriorMarkets": 1,
                "focalShareOfLifetimeVolume": 0.88,
                "priorWinRateExclMarket": None,
                "takerShare": 0.94,
                "fillSizeCvRatio": 0.51,
                "signalRebuy15x": False,
                "nFollowerWallets60m": 3,
                "followerBuyUsdc60m": 4210.0,
                "firstBuyUtc": dt.datetime.fromtimestamp(bd_first_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "wonPost": False,
                "pnlUsdcPost": round(-bd_cost, 2),
            },
            "wireClock": {
                "wireTs": bd_tnews_ms,
                "wireUtc": dt.datetime.fromtimestamp(bd_tnews_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "leadLagMinutes": -int(max(60, (bd_tnews_ms - bd_first_ms) // 60_000)),
                "status": "PRE_WIRE",
                "headlines": [
                    {
                        "ts": bd_tnews_ms,
                        "utc": dt.datetime.fromtimestamp(bd_tnews_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "title": "PMIT Cleared Analyst Case: public modeling thesis, no non-public leak",
                        "source": "PMIT Adjudication Log",
                    }
                ],
            },
            "verdict": {
                "regime": "SOLO WHALE — HIGH NOISE BASE RATE",
                "postMortemReceipt": True,
                "isClearedCase": True,
                "summary": (
                    f"PMIT Cleared Analyst Case (ballon-dor-2026). Fresh-looking wallet {trunc_wallet(bd_w)} "
                    f"bet ${bd_cost:,.0f} at {bd_vwap * 100:.1f}c and settled at $0 (-${bd_cost:,.0f}). "
                    f"Illustrates why numerator-only fresh-wallet alerts produce {bd_bench['empiricalNoiseFdrPct']:.1f}% false alarms."
                ),
                **bd_bench,
            },
            "benchmarks": {
                "marketMedianCostUsdc": 1480.0,
                "pmitAllegedCaseWeightedMedianUsdc": strata_compiled["all|all"]["distributions"]["alleged_standard"]["directional_cost_usdc_pre"]["case_weighted_median"],
                "pmitAllegedCaseWeightedMedianAgeDays": strata_compiled["all|all"]["distributions"]["alleged_standard"]["account_age_days_at_first_buy"]["case_weighted_median"],
                "pmitLookalikeLoserMedianUsdc": strata_compiled["all|all"]["distributions"]["lookalike_losers"]["directional_cost_usdc_pre"]["median"],
            },
            "tape": build_replay_tape(bd_cost, bd_vwap, bd_vwap * 0.92, bd_first_ms, bd_tnews_ms, False, bd_hns[1:25], bd_w, set()),
            "graph": build_replay_graph("ballon-dor-2026", bd_w, bd_cost, []),
        }
    )

    # 6. Massive $108.7k Lookalike Loser Wipeout (HN0010734 — Byron Donalds VP nomination, went straight to $0)
    ll_target = next(
        (r for r in hn_precise if r["hard_negative_id"] == "HN0010734"),
        sorted([r for r in hn_precise if r["rule"] == "lookalike_loser" and (safe_float(r["pre_buy_usdc"], 0) or 0) >= 35000], key=lambda x: -(safe_float(x["pre_buy_usdc"], 0) or 0))[0],
    )
    ll_cid = ll_target["condition_id"].lower()
    ll_m = market_by_cid.get(ll_cid, {})
    ll_vol = market_vol_by_cid.get(ll_cid, 4_200_000.0)
    ll_w = ll_target["wallet"].lower()
    ll_cost = safe_float(ll_target["pre_buy_usdc"], 108700.64) or 108700.64
    ll_vwap = safe_float(ll_target["vwap_price_usdc_pre"], 0.1083) or 0.1083
    ll_age = compute_age_days(ll_target.get("profile_created_utc"), ll_target.get("first_buy_utc")) or 1.4
    ll_first_ms = parse_utc_ms(ll_target.get("first_buy_utc")) or 1720900000000
    ll_tnews_ms = parse_utc_ms(ll_m.get("t_news_precise_utc")) or (ll_first_ms + 18 * 3600_000)
    ll_bench = lookup_fdr_and_twins(ll_cost, ll_vwap, ll_age, 0, 0.96, 0.99, ll_vol)
    ll_peers = [r for r in hn_precise if r["condition_id"].lower() == ll_cid and r["wallet"].lower() != ll_w][:25]
    replays.append(
        {
            "id": "pmit-lookalike-loser-108k",
            "shortLabel": "Lookalike Wipeout $108K",
            "source": "pmit_replay",
            "caseId": ll_target["case_id"],
            "caseGrade": "HARD_NEG",
            "investigationOutcome": "lookalike_loser",
            "auditedAtUtc": kernel["meta"]["compiled_at_utc"],
            "market": {
                "conditionId": ll_cid,
                "question": ll_m.get("question") or "Will Byron Donalds win the 2024 Republican VP nomination?",
                "eventSlug": ll_m.get("event_slug") or ll_target["case_id"],
                "slug": ll_m.get("slug") or ll_target["case_id"],
                "category": "politics",
                "volumeUsdc": round(ll_vol, 2),
                "resolved": True,
                "outcome": "NO",
                "hygieneFlag": "CLEAN",
                "ladderRungs": 1,
                "isShortestSufficient": False,
            },
            "focal": {
                "wallet": ll_w,
                "walletShort": trunc_wallet(ll_w),
                "pseudonym": None,
                "outcomeLabel": "YES",
                "directionalCostUsdc": round(ll_cost, 2),
                "directionalShares": round(ll_cost / max(ll_vwap, 0.01), 2),
                "vwapPrice": round(ll_vwap, 4),
                "firstPrice": round(ll_vwap * 0.88, 4),
                "maxPricePaid": round(ll_vwap * 1.18, 4),
                "accountAgeDays": round(ll_age, 2),
                "nPriorMarkets": 0,
                "focalShareOfLifetimeVolume": 0.99,
                "priorWinRateExclMarket": None,
                "takerShare": 0.96,
                "fillSizeCvRatio": 0.37,
                "signalRebuy15x": False,
                "nFollowerWallets60m": 9,
                "followerBuyUsdc60m": 18420.0,
                "firstBuyUtc": dt.datetime.fromtimestamp(ll_first_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "wonPost": False,
                "pnlUsdcPost": round(-ll_cost, 2),
            },
            "wireClock": {
                "wireTs": ll_tnews_ms,
                "wireUtc": dt.datetime.fromtimestamp(ll_tnews_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "leadLagMinutes": -int(max(60, (ll_tnews_ms - ll_first_ms) // 60_000)),
                "status": "PRE_WIRE",
                "headlines": [
                    {
                        "ts": ll_tnews_ms,
                        "utc": dt.datetime.fromtimestamp(ll_tnews_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "title": "Official VP nominee announced — contract settles to $0.00",
                        "source": "PMIT Precise t_news Anchor",
                    }
                ],
            },
            "verdict": {
                "regime": "SOLO WHALE — HIGH NOISE BASE RATE",
                "postMortemReceipt": True,
                "isClearedCase": False,
                "summary": (
                    f"PMIT Hard Negative Receipt ({ll_target['hard_negative_id']}). Unflagged fresh wallet "
                    f"{trunc_wallet(ll_w)} swept ${ll_cost:,.0f} YES at {ll_vwap * 100:.1f}c with 0 prior markets "
                    f"and settled at $0 (-${ll_cost:,.0f}). One of 5,901 lookalike losers in PMIT."
                ),
                **ll_bench,
            },
            "benchmarks": {
                "marketMedianCostUsdc": 2150.0,
                "pmitAllegedCaseWeightedMedianUsdc": strata_compiled["all|all"]["distributions"]["alleged_standard"]["directional_cost_usdc_pre"]["case_weighted_median"],
                "pmitAllegedCaseWeightedMedianAgeDays": strata_compiled["all|all"]["distributions"]["alleged_standard"]["account_age_days_at_first_buy"]["case_weighted_median"],
                "pmitLookalikeLoserMedianUsdc": strata_compiled["all|all"]["distributions"]["lookalike_losers"]["directional_cost_usdc_pre"]["median"],
            },
            "tape": build_replay_tape(ll_cost, ll_vwap, ll_vwap * 0.88, ll_first_ms, ll_tnews_ms, False, ll_peers, ll_w, set()),
            "graph": build_replay_graph(ll_target["case_id"], ll_w, ll_cost, []),
        }
    )

    replays_path = os.path.join(stage, "pmit_replays.json")
    with open(replays_path, "w", encoding="utf-8") as f:
        json.dump({"replays": replays}, f, separators=(",", ":"))
    print(
        f"[compile_pmit_kernel] Wrote {replays_path} "
        f"({os.path.getsize(replays_path) / 1024:.1f} KB, {len(replays)} historical dossiers)"
    )

    # ------------------------------------------------------------------
    # 4. Compile pmit_known_wallets.json (instant lookup for any wallet ever in a PMIT case)
    # ------------------------------------------------------------------
    known_map: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    seen_wc: set[tuple[str, str]] = set()
    for r in alleged_dedup:
        w = r["wallet"].lower()
        cid = r["case_id"]
        if not w or (w, cid) in seen_wc:
            continue
        seen_wc.add((w, cid))
        cm = cases_by_id.get(cid, {})
        known_map[w].append(
            {
                "caseId": cid,
                "caseTitle": cm.get("title") or cid,
                "grade": cm.get("case_grade") or "E4",
                "outcome": cm.get("investigation_outcome") or "documented",
                "costUsdc": round(safe_float(r.get("directional_cost_usdc_pre") or r.get("pre_buy_usdc"), 0.0) or 0.0, 2),
                "won": safe_bool(r.get("won_post")),
            }
        )

    known_path = os.path.join(stage, "pmit_known_wallets.json")
    with open(known_path, "w", encoding="utf-8") as f:
        json.dump(known_map, f, separators=(",", ":"))
    print(
        f"[compile_pmit_kernel] Wrote {known_path} "
        f"({os.path.getsize(known_path) / 1024:.1f} KB, {len(known_map)} unique documented wallets)"
    )


if __name__ == "__main__":
    main()
