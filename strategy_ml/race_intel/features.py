"""
Training sets built from the lap table (collect.py / collect_openf1.py).

Every feature is something the game can also compute for one of its cars,
and tyre age is always relative to the compound's normal stint length at that
event ("life_frac"), so what the models learn about real races transfers to
the game's own tyre model instead of copying real-world lap counts.

    degradation   clean racing laps → seconds lost to tyre age, per compound
    pit           every racing lap → did the car pit at the end of it?
    undercut      a car pits within 3.5 s of the car ahead → did it get ahead?
    overtake      a car within 1.2 s of the car ahead → did it pass next lap?
    weather       laps with weather data → were teams on intermediates/wets?
"""

import numpy as np
import pandas as pd

FUEL_EFFECT_FULL_TANK = 3.0  # seconds, same constant as game/paceModel.js
DRY = ["SOFT", "MEDIUM", "HARD"]
WET = ["INTERMEDIATE", "WET"]
SOFTNESS = {"SOFT": 2, "MEDIUM": 1, "HARD": 0, "INTERMEDIATE": 0, "WET": 0}


def prepare(laps):
    """Clean types, add per-lap race context (gaps, pit flags, reference tyre life)."""
    d = laps.copy()
    d = d[d["lap"].notna() & d["driver"].notna()]
    d["compound"] = d["compound"].astype(str).str.upper().where(lambda c: c.isin(DRY + WET), "UNKNOWN")
    for c in ["lap", "total_laps", "position", "lap_time", "tyre_life", "session_time", "stint",
              "track_temp", "air_temp", "humidity", "rainfall"]:
        d[c] = pd.to_numeric(d[c], errors="coerce")
    d["race"] = d["year"].astype(str) + "-" + d["round"].astype(str).str.zfill(2)
    d["rain"] = (d["rainfall"].fillna(0) > 0).astype(int)
    d["wet_tyre"] = d["compound"].isin(WET).astype(int)
    d = d.sort_values(["race", "driver", "lap"]).reset_index(drop=True)

    # Order and gaps at the end of each lap (by line-crossing time)
    d["order"] = d.groupby(["race", "lap"])["session_time"].rank(method="first")
    d = d.sort_values(["race", "lap", "order"])
    d["gap_ahead"] = d.groupby(["race", "lap"])["session_time"].diff()
    d["gap_behind"] = -d.groupby(["race", "lap"])["session_time"].diff(-1)
    d["driver_ahead"] = d.groupby(["race", "lap"])["driver"].shift(1)
    d = d.sort_values(["race", "driver", "lap"]).reset_index(drop=True)

    # Reference tyre life: 85th percentile of stint length per race and compound
    stint_len = d.groupby(["race", "driver", "stint", "compound"])["tyre_life"].max().reset_index()
    ref = stint_len.groupby(["race", "compound"])["tyre_life"].quantile(0.85).rename("ref_life")
    glob = stint_len.groupby("compound")["tyre_life"].quantile(0.85).rename("ref_life_global")
    d = d.merge(ref, on=["race", "compound"], how="left").merge(glob, on="compound", how="left")
    d["ref_life"] = d["ref_life"].fillna(d["ref_life_global"]).fillna(25).clip(lower=8)
    d["life_frac"] = (d["tyre_life"] / d["ref_life"]).clip(0, 3)

    d["laps_left"] = d["total_laps"] - d["lap"]
    d["laps_left_frac"] = (d["laps_left"] / d["total_laps"]).clip(0, 1)
    d["field"] = d.groupby(["race", "lap"])["driver"].transform("count")
    d["position_norm"] = ((d["order"] - 1) / (d["field"] - 1).clip(lower=1)).clip(0, 1)

    # Has this car used two dry compounds yet?
    dry = d["compound"].isin(DRY)
    d["_dry_code"] = np.where(dry, d["compound"], None)
    used = []
    for (_, _), g in d.groupby(["race", "driver"], sort=False):
        seen = set()
        vals = []
        for c in g["_dry_code"]:
            if c:
                seen.add(c)
            vals.append(len(seen))
        used.append(pd.Series(vals, index=g.index))
    d["dry_used"] = pd.concat(used) if used else 0
    race_wet = d.groupby("race")["wet_tyre"].transform("max")
    d["needs_compound"] = ((d["dry_used"] < 2) & (race_wet == 0)).astype(int)
    d["can_reach_end"] = (d["laps_left"] <= (d["ref_life"] - d["tyre_life"])).astype(int)
    d["wrong_tyre"] = (((d["rain"] == 1) & dry) | ((d["rain"] == 0) & d["compound"].isin(WET))).astype(int)

    # Did the car directly ahead pit on this lap? (a cover-the-undercut signal)
    pits = d[["race", "lap", "driver", "pit_in"]].rename(columns={"driver": "driver_ahead", "pit_in": "ahead_pitted"})
    d = d.merge(pits, on=["race", "lap", "driver_ahead"], how="left")
    d["ahead_pitted"] = d["ahead_pitted"].fillna(0).astype(int)

    # Track overtaking index: share of green laps where a non-pitting car gained a place
    d["prev_order"] = d.groupby(["race", "driver"])["order"].shift(1)
    d["prev_gap_ahead"] = d.groupby(["race", "driver"])["gap_ahead"].shift(1)
    d["prev_driver_ahead"] = d.groupby(["race", "driver"])["driver_ahead"].shift(1)
    green = (d["sc"] == 0) & (d["vsc"] == 0) & (d["pit_in"] == 0) & (d["pit_out"] == 0) & (d["lap"] > 2)
    gained = (d["order"] < d["prev_order"]) & green
    idx = (gained.groupby(d["race"]).sum() / green.groupby(d["race"]).sum().clip(lower=1)).rename("overtake_index")
    d = d.merge(idx, left_on="race", right_index=True, how="left")
    return d.drop(columns=["_dry_code"])


def degradation_set(d):
    """Clean dry laps with seconds lost against the start of their stint (fuel corrected)."""
    x = d[(d["pit_in"] == 0) & (d["pit_out"] == 0) & (d["sc"] == 0) & (d["vsc"] == 0) &
          (d["lap"] > 1) & (d["rain"] == 0) & d["compound"].isin(DRY) & d["lap_time"].notna()].copy()
    med = x.groupby("race")["lap_time"].transform("median")
    x = x[x["lap_time"] < med * 1.07]
    x["fc_time"] = x["lap_time"] - FUEL_EFFECT_FULL_TANK * (1 - x["lap"] / x["total_laps"])
    x = x.sort_values(["race", "driver", "stint", "lap"])
    grp = x.groupby(["race", "driver", "stint"])
    x["stint_lap"] = grp.cumcount()
    x["base_age"] = grp["tyre_life"].transform("min")
    base = x[x["stint_lap"] < 3].groupby(["race", "driver", "stint"])["fc_time"].median().rename("base")
    x = x.merge(base, on=["race", "driver", "stint"], how="left")
    x["age"] = x["tyre_life"] - x["base_age"]
    x["loss"] = x["fc_time"] - x["base"]
    x = x[(x["age"] >= 0) & x["loss"].between(-2.5, 6)]
    x["track_temp_c"] = x["track_temp"].fillna(x["track_temp"].median()) - 35
    return x


def pit_set(d):
    x = d[(d["lap"] > 1) & (d["laps_left"] >= 2) & d["compound"].ne("UNKNOWN") & d["tyre_life"].notna()].copy()
    x["gap_ahead_c"] = x["gap_ahead"].fillna(30).clip(0, 30)
    x["gap_behind_c"] = x["gap_behind"].fillna(30).clip(0, 30)
    x["over_life"] = (x["life_frac"] - 1).clip(lower=0)
    x["soft"] = (x["compound"] == "SOFT").astype(int)
    x["medium"] = (x["compound"] == "MEDIUM").astype(int)
    x["label"] = x["pit_in"].astype(int)
    return x


def undercut_set(d):
    """Car A pits within 3.5 s behind car B, B stops 1–6 laps later: was A ahead once both had stopped?"""
    key = d.set_index(["race", "driver", "lap"])
    rows = []
    stops = d[d["pit_in"] == 1][["race", "driver", "lap"]]
    stop_laps = stops.groupby(["race", "driver"])["lap"].apply(list).to_dict()
    for _, a in d[(d["pit_in"] == 1) & (d["sc"] == 0) & (d["vsc"] == 0)].iterrows():
        # Gap and rival from the lap before the in-lap (pit entry inflates the in-lap gap)
        b = a["prev_driver_ahead"]
        gap = a["prev_gap_ahead"]
        if not isinstance(b, str) or not (0 < (gap if gap == gap else 99) < 3.5):
            continue
        b_stops = [l for l in stop_laps.get((a["race"], b), []) if a["lap"] < l <= a["lap"] + 6]
        if not b_stops:
            continue
        lb = b_stops[0]
        try:
            a_after = key.loc[(a["race"], a["driver"], lb + 2), "order"]
            b_after = key.loc[(a["race"], b, lb + 2), "order"]
            b_now = key.loc[(a["race"], b, a["lap"])]
        except KeyError:
            continue
        rows.append({
            "race": a["race"],
            "gap": gap,
            "tyre_age_delta": (b_now["tyre_life"] or 0) - (a["tyre_life"] or 0),
            "ahead_life_frac": b_now["life_frac"],
            "life_frac": a["life_frac"],
            "overtake_index": a["overtake_index"],
            "laps_left_frac": a["laps_left_frac"],
            "label": int(a_after < b_after),
        })
    return pd.DataFrame(rows)


def overtake_set(d):
    """Car within 1.2 s of the car ahead at the end of lap L: ahead of it at the end of L+1?"""
    x = d[(d["gap_ahead"] > 0) & (d["gap_ahead"] < 1.2) & (d["lap"] > 2) & (d["sc"] == 0) & (d["vsc"] == 0)].copy()
    nxt = d[["race", "driver", "lap", "order", "pit_in", "pit_out", "sc", "vsc"]].copy()
    nxt["lap"] = nxt["lap"] - 1
    x = x.merge(nxt.add_suffix("_n").rename(columns={"race_n": "race", "driver_n": "driver", "lap_n": "lap"}),
                on=["race", "driver", "lap"], how="inner")
    ah = d[["race", "driver", "lap", "lap_time", "tyre_life", "compound", "pit_in", "order"]].rename(
        columns={"driver": "driver_ahead", "lap_time": "a_time", "tyre_life": "a_life", "compound": "a_comp", "pit_in": "a_pit", "order": "a_order"})
    x = x.merge(ah, on=["race", "lap", "driver_ahead"], how="inner")
    ahn = d[["race", "driver", "lap", "order", "pit_in"]].rename(columns={"driver": "driver_ahead", "order": "a_order_n", "pit_in": "a_pit_n"})
    ahn["lap"] = ahn["lap"] - 1
    x = x.merge(ahn, on=["race", "lap", "driver_ahead"], how="inner")
    x = x[(x["pit_in"] == 0) & (x["a_pit"] == 0) & (x["pit_in_n"] == 0) & (x["a_pit_n"] == 0) &
          (x["pit_out_n"] == 0) & (x["sc_n"] == 0) & (x["vsc_n"] == 0)]
    x["pace_delta"] = (x["a_time"] - x["lap_time"]).clip(-3, 3)
    x["tyre_age_delta"] = (x["a_life"] - x["tyre_life"]).clip(-30, 30)
    x["softness_delta"] = x["compound"].map(SOFTNESS).fillna(1) - x["a_comp"].map(SOFTNESS).fillna(1)
    x["drs"] = (x["gap_ahead"] < 1.0).astype(int)
    x["label"] = (x["order_n"] < x["a_order_n"]).astype(int)
    return x


def weather_set(d):
    x = d[d["humidity"].notna() & d["track_temp"].notna() & d["compound"].ne("UNKNOWN")].copy()
    x["label"] = x["wet_tyre"]
    return x
