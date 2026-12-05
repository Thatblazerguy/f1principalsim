"""
Load the Kaggle "F1 race and qualifying data" set (rprkh15, 1950–2022) into
one row per car per Grand Prix.

    python -m race_intel.results_kaggle            # download (kagglehub) and summarise
    python -m race_intel.results_kaggle --path DIR # use an existing copy

The set has classification results only (race finishing order, laps, points,
qualifying times), with no laps, tyres or pit stops. It feeds the results
models in train_results.py, not the lap-level strategy models.

Grid is taken as the qualifying position: the set has no grid penalties.
"""

import argparse
import glob
import os
import re

import numpy as np
import pandas as pd

from .collect import DATA_DIR

DATASET = "rprkh15/f1-race-and-qualifying-data"
CACHE = os.path.join(DATA_DIR, "kaggle_results.csv.gz")


def dataset_path(path=None):
    if path:
        return path
    import kagglehub  # training-only dependency

    return kagglehub.dataset_download(DATASET)


def _seconds(v):
    """'1:19.495' or '79.495' → seconds; anything else → NaN."""
    if not isinstance(v, str):
        return np.nan
    m = re.fullmatch(r"\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*", v)
    if not m:
        return np.nan
    return int(m.group(1) or 0) * 60 + float(m.group(2))


def _slug(name):
    return re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")


def _year_dirs(root):
    out = {}
    for d in glob.glob(os.path.join(root, "**", "Race Results"), recursive=True):
        year = int(re.findall(r"(\d{4})", d)[-1])
        out[year] = os.path.dirname(d)
    return dict(sorted(out.items()))


def load_results(path=None, refresh=False):
    if not refresh and path is None and os.path.exists(CACHE):
        return pd.read_csv(CACHE)
    root = dataset_path(path)
    rows = []
    for year, ydir in _year_dirs(root).items():
        overall = os.path.join(ydir, "Race Results", "overall_race_results.csv")
        order = {}
        if os.path.exists(overall):
            o = pd.read_csv(overall)
            for i, r in o.iterrows():
                order.setdefault(_slug(r["Grand Prix"]), (i + 1, r.get("Date")))
        for f in sorted(glob.glob(os.path.join(ydir, "Race Results", "*_race_results.csv"))):
            gp = os.path.basename(f).replace("_race_results.csv", "")
            if gp == "overall":
                continue
            race = pd.read_csv(f, dtype=str)
            qf = os.path.join(ydir, "Qualifying Results", f"{gp}_qualifying_results.csv")
            quali = pd.read_csv(qf, dtype=str) if os.path.exists(qf) else None
            rnd, date = order.get(gp, (np.nan, None))
            q_by = {}
            if quali is not None:
                tcols = [c for c in ("Q3", "Q2", "Q1", "Time") if c in quali.columns]
                for _, q in quali.iterrows():
                    best = np.nanmin([_seconds(q[c]) for c in tcols] or [np.nan]) if tcols else np.nan
                    pos = pd.to_numeric(q["Position"], errors="coerce")
                    q_by[str(q["Driver"]).strip()] = (pos, best)
            for _, r in race.iterrows():
                drv = str(r["Driver"]).strip()
                pos = pd.to_numeric(r["Position"], errors="coerce")
                qpos, qtime = q_by.get(drv, (np.nan, np.nan))
                rows.append({
                    "year": year, "gp": gp, "round": rnd, "date": date,
                    "driver": drv, "car": str(r["Car"]).strip(),
                    "finish": pos, "classified": int(np.isfinite(pos)),
                    "status": str(r.get("Time/Retired", "")),
                    "laps": pd.to_numeric(r.get("Laps"), errors="coerce"),
                    "points": pd.to_numeric(r.get("Points"), errors="coerce"),
                    "grid": qpos, "quali_time": qtime,
                })
    df = pd.DataFrame(rows)
    # silence the all-NaN nanmin warning's effect: leave NaN as is
    df["race_id"] = df["year"].astype(str) + "-" + df["gp"]
    df["field"] = df.groupby("race_id")["driver"].transform("count")
    # Car strength in that race: the team's best qualifying position, ranked among teams
    team_best = df.groupby(["race_id", "car"])["grid"].min().rename("team_best_grid").reset_index()
    team_best["car_rank"] = team_best.groupby("race_id")["team_best_grid"].rank(method="first")
    team_best["teams"] = team_best.groupby("race_id")["car"].transform("count")
    df = df.merge(team_best, on=["race_id", "car"], how="left")
    # Career order and starts before this race
    df["order"] = df["year"] * 100 + df["round"].fillna(50)
    df = df.sort_values(["driver", "order"]).reset_index(drop=True)
    df["starts_before"] = df.groupby("driver").cumcount()
    os.makedirs(DATA_DIR, exist_ok=True)
    if path is None:
        df.to_csv(CACHE, index=False)
    return df


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--path", default=None, help="folder of an already downloaded copy")
    p.add_argument("--refresh", action="store_true")
    a = p.parse_args(argv)
    df = load_results(a.path, refresh=a.refresh or bool(a.path))
    print(f"{df.race_id.nunique()} races, {len(df)} entries, {df.driver.nunique()} drivers, "
          f"{df.year.min()}–{df.year.max()}; grid known for {df.grid.notna().mean():.0%}, "
          f"qualifying time for {df.quali_time.notna().mean():.0%}")


if __name__ == "__main__":
    main()
