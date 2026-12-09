"""
Circuit strategy statistics from the historical lap table.

    python -m race_intel.circuit_stats          # uses every data/laps_*.csv.gz

The race-intelligence models (train.py) learn how tyres, pit calls and
overtakes behave on average. This module keeps what is specific to each
circuit, so the strategy generator can tell Bahrain from Monaco:

    stints        how long each compound actually ran here (mean, 85th pct)
    degradation   seconds lost per lap of tyre age here, per compound
                  (fuel corrected, median of per-stint slopes)
    pace          fresh-tyre pace of each compound against the medium
    pit lane      time lost to a green-flag stop (in-lap + out-lap)
    stops         how many stops finishers made, where they stopped, and how
                  each stop count and compound sequence finished
    neutral       safety cars and VSCs per race, and when they came
    weather       rain, track and air temperature
    undercut      how often an undercut attempt worked here
    overtaking    share of green laps where a car gained a place

Everything is a descriptive statistic with its sample size: the game shrinks
small samples toward the all-circuit average itself (game/strategy/circuitIntel.js)
instead of trusting two races per circuit as if they were a law.

Writes:
    strategy_ml/models/circuit_strategy_stats.json
    data/circuitStrategyStats.js                   (bundled with the game)
"""

import argparse
import datetime as dt
import json
import os
import sys

import numpy as np
import pandas as pd

from .collect import ROOT, load_laps
from .features import DRY, WET, degradation_set, prepare, undercut_set

REPO = os.path.dirname(ROOT)
JSON_OUT = os.path.join(ROOT, "models", "circuit_strategy_stats.json")
JS_OUT = os.path.join(REPO, "data", "circuitStrategyStats.js")
ABBR = {"SOFT": "S", "MEDIUM": "M", "HARD": "H", "INTERMEDIATE": "I", "WET": "W"}


def r(x, n=3):
    """Round to a JSON-friendly float (None for NaN)."""
    if x is None:
        return None
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return None if not np.isfinite(x) else round(x, n)


def stint_table(d):
    """
    One row per stint: compound, laps, start/end lap, whether it ran to the flag,
    and whether it began with a free tyre change under a red flag (the out-lap
    takes several minutes), which is not a pit stop and doesn't count as one.
    """
    ref = d.groupby("race")["lap_time"].median().rename("race_med")
    first_lap = d.merge(ref, on="race").assign(
        red=lambda x: x["lap_time"].isna() | (x["lap_time"] > 3 * x["race_med"]))
    first_lap = first_lap.sort_values("lap").groupby(["race", "driver", "stint"]).head(1)[["race", "driver", "stint", "lap", "red"]]
    s = (d.groupby(["race", "driver", "stint"])
           .agg(compound=("compound", lambda c: c.mode().iat[0] if len(c.mode()) else "UNKNOWN"),
                start=("lap", "min"), end=("lap", "max"), total=("total_laps", "max"))
           .reset_index())
    s["laps"] = s["end"] - s["start"] + 1
    last = d.groupby(["race", "driver"])["lap"].max().rename("last_lap")
    s = s.merge(last, on=["race", "driver"])
    s["to_flag"] = s["end"] >= s["total"]
    s["retired_in"] = (s["end"] == s["last_lap"]) & (s["last_lap"] < s["total"] * 0.9)
    s = s.merge(first_lap.rename(columns={"lap": "_l"}), on=["race", "driver", "stint"], how="left")
    s["free_change"] = s["red"].fillna(False).astype(bool) & (s["start"] > 1)
    s = s.drop(columns=["_l", "red"]).sort_values(["race", "driver", "start"])
    # A stint cut short by a red-flag tyre change says nothing about tyre life
    s["next_free"] = s.groupby(["race", "driver"])["free_change"].shift(-1).fillna(False).astype(bool)
    return s.reset_index(drop=True)


def per_stint_slopes(deg):
    """Least-squares slope of fuel-corrected loss vs tyre age, per stint with 6+ clean laps."""
    rows = []
    for (race, drv, stint), g in deg.groupby(["race", "driver", "stint"]):
        if len(g) < 6 or g["age"].nunique() < 4:
            continue
        a = g["age"].to_numpy(float)
        y = g["loss"].to_numpy(float)
        slope = np.polyfit(a, y, 1)[0]
        if -0.3 < slope < 0.6:
            rows.append({"race": race, "compound": g["compound"].iat[0], "slope": slope})
    return pd.DataFrame(rows)


def pit_losses(d):
    """Green-flag stop cost: in-lap + out-lap against the driver's median clean lap in that race."""
    clean = d[(d["pit_in"] == 0) & (d["pit_out"] == 0) & (d["sc"] == 0) & (d["vsc"] == 0) & (d["lap"] > 1)]
    ref = clean.groupby(["race", "driver"])["lap_time"].median().rename("ref")
    key = d.set_index(["race", "driver", "lap"])
    out = []
    for _, p in d[(d["pit_in"] == 1)].iterrows():
        k_in = (p["race"], p["driver"], p["lap"])
        k_out = (p["race"], p["driver"], p["lap"] + 1)
        if k_out not in key.index:
            continue
        o = key.loc[k_out]
        if p["sc"] or p["vsc"] or o["sc"] or o["vsc"] or p["rain"]:
            continue
        rf = ref.get((p["race"], p["driver"]))
        if rf is None or not np.isfinite(rf) or not np.isfinite(p["lap_time"]) or not np.isfinite(o["lap_time"]):
            continue
        loss = p["lap_time"] + o["lap_time"] - 2 * rf
        if 10 < loss < 45:
            out.append({"race": p["race"], "loss": loss})
    return pd.DataFrame(out, columns=["race", "loss"])


def neutralisations(d):
    """Per race: safety-car / VSC deployments (contiguous lap ranges) and the first one's lap fraction."""
    rows = []
    for race, g in d.groupby("race"):
        total = g["total_laps"].max()
        per_lap = g.groupby("lap")[["sc", "vsc"]].max().sort_index()
        row = {"race": race}
        for kind in ["sc", "vsc"]:
            flags = per_lap[kind].fillna(0).astype(int).to_numpy()
            laps = per_lap.index.to_numpy()
            starts = [laps[i] for i in range(len(flags)) if flags[i] and (i == 0 or not flags[i - 1])]
            row[kind] = len(starts)
            row[f"{kind}_laps"] = int(flags.sum())
            row[f"{kind}_first_frac"] = (starts[0] / total) if starts else np.nan
        rows.append(row)
    return pd.DataFrame(rows)


def finishers(d, stints):
    """Classified finishers: final position, lap-1 position, stops and compound sequence."""
    last = d.sort_values("lap").groupby(["race", "driver"]).tail(1)
    first = d[d["lap"] == 1][["race", "driver", "position"]].rename(columns={"position": "lap1_pos"})
    f = last[["race", "driver", "team", "lap", "total_laps", "position"]].merge(first, on=["race", "driver"], how="left")
    f = f[f["lap"] >= 0.9 * f["total_laps"]].copy()
    seq = (stints.sort_values("start").groupby(["race", "driver"])["compound"]
           .apply(lambda c: "-".join(ABBR.get(x, "?") for x in c)).rename("sequence"))
    free = stints.groupby(["race", "driver"])["free_change"].sum().rename("free_changes")
    f = f.merge(seq, on=["race", "driver"], how="left").merge(free, on=["race", "driver"], how="left")
    f["stops"] = f["sequence"].fillna("").str.count("-") - f["free_changes"].fillna(0).astype(int)
    f["gain"] = f["lap1_pos"] - f["position"]
    return f


def stop_windows(stints, f):
    """Pit laps as a share of race distance for one- and two-stop finishers."""
    out = {}
    pits = (stints[~stints["to_flag"] & ~stints["next_free"]].sort_values("end").groupby(["race", "driver"])
            .apply(lambda g: list(g["end"] / g["total"]), include_groups=False).rename("pits"))
    x = f.merge(pits, on=["race", "driver"], how="left")
    for n in [1, 2]:
        sel = x[(x["stops"] == n) & x["pits"].apply(lambda p: isinstance(p, list) and len(p) == n)]
        if len(sel) < 3:
            continue
        arr = np.array(sel["pits"].tolist())
        out[str(n)] = {"n": int(len(sel)),
                       "median": [r(v) for v in np.median(arr, axis=0)],
                       "p25": [r(v) for v in np.quantile(arr, 0.25, axis=0)],
                       "p75": [r(v) for v in np.quantile(arr, 0.75, axis=0)]}
    return out


def event_stats(event, d, stints, f, slopes, pits, neut, uc, global_ref):
    races = sorted(d["race"].unique())
    wet_share = d.groupby("race")["wet_tyre"].mean()
    wet_races = [rc for rc in races if wet_share.get(rc, 0) > 0.1]
    dry_races = [rc for rc in races if rc not in wet_races]
    fd = f[f["race"].isin(dry_races)]
    sd = stints[stints["race"].isin(dry_races) & ~stints["retired_in"] & ~stints["next_free"]]
    red_races = sorted(stints[stints["free_change"]]["race"].unique())

    out = {
        "event": event,
        "years": sorted(int(y) for y in d["year"].unique()),
        "races": len(races),
        "dryRaces": len(dry_races),
        "wetRaces": len(wet_races),
        "redFlagRaces": len(red_races),
        "laps": int(round(d.groupby("race")["total_laps"].max().mean())),
        "medianLapTime": r(d[(d["sc"] == 0) & (d["vsc"] == 0) & (d["pit_in"] == 0) & (d["pit_out"] == 0)]["lap_time"].median(), 3),
    }

    comp = {}
    for c in DRY:
        cs = sd[sd["compound"] == c]
        mid = cs[~cs["to_flag"]]  # completed stints end on a pit call, not the flag
        sl = slopes[(slopes["race"].isin(dry_races)) & (slopes["compound"] == c)]["slope"] if len(slopes) else pd.Series(dtype=float)
        comp[c.capitalize()] = {
            "stints": int(len(cs)),
            "stintMean": r(cs["laps"].mean(), 1),
            "stintP85": r(mid["laps"].quantile(0.85) if len(mid) else np.nan, 1),
            "usageShare": r(len(cs) / max(1, len(sd))),
            "startShare": r((cs["start"] == 1).sum() / max(1, (sd["start"] == 1).sum())),
            "degSlope": r(sl.median() if len(sl) else np.nan, 4),
            "degStints": int(len(sl)),
            "degVsAvg": r(sl.median() / global_ref["deg"][c] if len(sl) and global_ref["deg"].get(c) else np.nan),
            "lifeVsAvg": r(mid["laps"].quantile(0.85) / global_ref["life"][c] if len(mid) >= 3 and global_ref["life"].get(c) else np.nan),
        }
    out["compounds"] = comp

    # Fresh-tyre pace vs the medium (first three laps of a stint, fuel corrected)
    fresh = degradation_set(d[d["race"].isin(dry_races)]) if dry_races else pd.DataFrame()
    pace = {}
    if len(fresh):
        fr = fresh[fresh["age"] <= 2]
        med = fr.groupby(["race", "compound"])["fc_time"].median().unstack()
        if "MEDIUM" in med:
            for c in DRY:
                if c in med:
                    diff = (med[c] - med["MEDIUM"]).dropna()
                    pace[c.capitalize()] = {"delta": r(diff.mean()), "races": int(len(diff))}
    out["freshPaceVsMedium"] = pace

    pl = pits[pits["race"].isin(races)]["loss"]
    out["pitLoss"] = {"median": r(pl.median(), 2), "n": int(len(pl))}

    nn = neut[neut["race"].isin(races)]
    out["neutralisation"] = {
        "races": int(len(nn)),
        "scRaces": int((nn["sc"] > 0).sum()), "vscRaces": int((nn["vsc"] > 0).sum()),
        "scPerRace": r(nn["sc"].mean()), "vscPerRace": r(nn["vsc"].mean()),
        "scLapShare": r(nn["sc_laps"].sum() / max(1, d.groupby("race")["total_laps"].max().sum())),
        "firstScFrac": r(nn["sc_first_frac"].median()),
    }

    out["weather"] = {
        "rainLapShare": r(d["rain"].mean()),
        "wetTyreLapShare": r(d["wet_tyre"].mean()),
        "trackTemp": r(d["track_temp"].median(), 1),
        "airTemp": r(d["air_temp"].median(), 1),
        "humidity": r(d["humidity"].median(), 1),
    }

    u = uc[uc["race"].isin(races)] if len(uc) else uc
    out["undercut"] = {"attempts": int(len(u)), "successRate": r(u["label"].mean()) if len(u) else None}
    out["overtakeIndex"] = r(d.groupby("race")["overtake_index"].first().mean(), 4)

    # Stop counts and compound sequences among dry-race finishers
    stops = []
    for n, g in fd.groupby("stops"):
        stops.append({"stops": int(n), "n": int(len(g)), "share": r(len(g) / max(1, len(fd))),
                      "meanFinish": r(g["position"].mean(), 2), "meanGain": r(g["gain"].mean(), 2),
                      "top5": int((g["position"] <= 5).sum())})
    out["stopCounts"] = stops
    seqs = []
    for s, g in fd.groupby("sequence"):
        if len(g) < 2:
            continue
        seqs.append({"sequence": s, "n": int(len(g)), "share": r(len(g) / max(1, len(fd))),
                     "meanFinish": r(g["position"].mean(), 2), "meanGain": r(g["gain"].mean(), 2),
                     "top5": int((g["position"] <= 5).sum())})
    out["sequences"] = sorted(seqs, key=lambda x: -x["n"])[:8]
    out["winners"] = [{"race": row["race"], "driver": row["driver"], "team": row["team"], "sequence": row["sequence"]}
                      for _, row in f[f["position"] == 1].sort_values("race").iterrows()]
    out["stopWindows"] = stop_windows(stints[stints["race"].isin(dry_races)], fd)
    return out


def build(years=None):
    laps = load_laps(years)
    if laps.empty:
        print("No lap data. Run `python -m race_intel.collect_openf1` first.")
        return None
    d = prepare(laps)
    print(f"{d['race'].nunique()} races, {len(d)} laps")
    stints = stint_table(d)
    f = finishers(d, stints)
    deg = degradation_set(d)
    slopes = per_stint_slopes(deg)
    pits = pit_losses(d)
    neut = neutralisations(d)
    uc = undercut_set(d)

    dry_stints = stints[~stints["to_flag"] & ~stints["retired_in"] & ~stints["next_free"]]
    global_ref = {
        "deg": {c: float(slopes[slopes["compound"] == c]["slope"].median()) for c in DRY if (slopes["compound"] == c).any()},
        "life": {c: float(dry_stints[dry_stints["compound"] == c]["laps"].quantile(0.85)) for c in DRY if (dry_stints["compound"] == c).any()},
    }
    events = {}
    for event, g in d.groupby("event"):
        rr = g["race"].unique()
        events[event] = event_stats(event, g, stints[stints["race"].isin(rr)], f[f["race"].isin(rr)],
                                    slopes[slopes["race"].isin(rr)] if len(slopes) else slopes,
                                    pits, neut, uc, global_ref)
        e = events[event]
        print(f"  {event:22s} {e['races']} races  pit {e['pitLoss']['median']}s  "
              f"deg S/M/H {e['compounds']['Soft']['degSlope']}/{e['compounds']['Medium']['degSlope']}/{e['compounds']['Hard']['degSlope']}  "
              f"SC {e['neutralisation']['scRaces']}/{e['races']}")

    all_pits = pits["loss"]
    stats = {
        "version": 1,
        "builtAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": {"races": int(d["race"].nunique()), "laps": int(len(d)),
                   "years": sorted(int(y) for y in d["year"].unique())},
        "global": {
            "degSlope": {c.capitalize(): r(v, 4) for c, v in global_ref["deg"].items()},
            "stintP85": {c.capitalize(): r(v, 1) for c, v in global_ref["life"].items()},
            "pitLoss": r(all_pits.median(), 2),
            "scRaceRate": r((neut["sc"] > 0).mean()),
            "vscRaceRate": r((neut["vsc"] > 0).mean()),
            "undercutSuccess": r(uc["label"].mean()) if len(uc) else None,
            "overtakeIndex": r(d.groupby("race")["overtake_index"].first().mean(), 4),
        },
        "events": events,
    }
    os.makedirs(os.path.dirname(JSON_OUT), exist_ok=True)
    with open(JSON_OUT, "w") as fh:
        json.dump(stats, fh, indent=1)
    with open(JS_OUT, "w") as fh:
        fh.write("// Generated by strategy_ml/race_intel/circuit_stats.py: do not edit by hand.\n")
        fh.write(f"// {stats['source']['races']} races, {stats['source']['laps']} laps "
                 f"({stats['source']['years'][0]}–{stats['source']['years'][-1]}), built {stats['builtAt']}.\n")
        fh.write("export const CIRCUIT_STRATEGY_STATS = ")
        json.dump(stats, fh, separators=(",", ":"))
        fh.write(";\n")
    print(f"wrote {JSON_OUT}\nwrote {JS_OUT}")
    return stats


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--years", type=int, nargs="*", default=None)
    args = p.parse_args(argv)
    return 0 if build(args.years) else 1


if __name__ == "__main__":
    sys.exit(main())
