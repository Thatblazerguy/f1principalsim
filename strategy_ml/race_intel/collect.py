"""
Download historical race laps with FastF1 and flatten them into one lap table.

    python -m race_intel.collect --years 2023 2024 --max-rounds 24

One row per driver per lap with timing, sectors, tyres, pit flags, track
status (SC/VSC), weather and team. Written to data/laps_<year>.csv.gz (the
data/ folder is gitignored). Sessions already collected are skipped, so the
command can be re-run to resume. FastF1 is only needed here and in training:
the game never calls it.
"""

import argparse
import os
import sys
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # strategy_ml/
DATA_DIR = os.path.join(ROOT, "data")
CACHE_DIR = os.path.join(ROOT, "fastf1_cache")

LAP_COLUMNS = [
    "year", "round", "event", "driver", "team", "lap", "total_laps", "position",
    "lap_time", "s1", "s2", "s3", "compound", "tyre_life", "fresh_tyre", "stint",
    "pit_in", "pit_out", "sc", "vsc", "yellow", "session_time",
    "air_temp", "track_temp", "humidity", "rainfall", "wind_speed",
]


def _seconds(series):
    return series.dt.total_seconds() if hasattr(series, "dt") else pd.to_numeric(series, errors="coerce")


def _status_flags(track_status):
    """FastF1 TrackStatus is a string of codes seen during the lap: 4 = SC, 6/7 = VSC, 2 = yellow."""
    s = track_status.fillna("").astype(str)
    return (
        s.str.contains("4").astype(int),
        s.str.contains("6|7").astype(int),
        s.str.contains("2").astype(int),
    )


def session_laps(year, rnd):
    import fastf1

    session = fastf1.get_session(year, rnd, "R")
    session.load(laps=True, telemetry=False, weather=True, messages=False)
    laps = session.laps.reset_index(drop=True)
    if laps.empty:
        return None

    out = pd.DataFrame({
        "year": year,
        "round": rnd,
        "event": session.event["EventName"],
        "driver": laps["Driver"].astype(str),
        "team": laps["Team"].astype(str),
        "lap": laps["LapNumber"].astype(float),
        "position": pd.to_numeric(laps["Position"], errors="coerce"),
        "lap_time": _seconds(laps["LapTime"]),
        "s1": _seconds(laps["Sector1Time"]),
        "s2": _seconds(laps["Sector2Time"]),
        "s3": _seconds(laps["Sector3Time"]),
        "compound": laps["Compound"].astype(str).str.upper(),
        "tyre_life": pd.to_numeric(laps["TyreLife"], errors="coerce"),
        "fresh_tyre": laps["FreshTyre"].astype(float) if "FreshTyre" in laps else np.nan,
        "stint": pd.to_numeric(laps["Stint"], errors="coerce"),
        "pit_in": laps["PitInTime"].notna().astype(int),
        "pit_out": laps["PitOutTime"].notna().astype(int),
        "session_time": _seconds(laps["Time"]),
    })
    out["total_laps"] = out["lap"].max()
    out["sc"], out["vsc"], out["yellow"] = _status_flags(laps["TrackStatus"])

    # Weather: nearest sample at or before the end of each lap
    w = session.weather_data
    if w is not None and not w.empty:
        w = w.copy()
        w["t"] = _seconds(w["Time"])
        w = w.sort_values("t")
        joined = pd.merge_asof(
            out.assign(t=lambda d: d["session_time"].fillna(0)).sort_values("t"),
            w[["t", "AirTemp", "TrackTemp", "Humidity", "Rainfall", "WindSpeed"]],
            on="t", direction="backward",
        ).sort_values(["driver", "lap"])
        out = joined.drop(columns=["t"]).rename(columns={
            "AirTemp": "air_temp", "TrackTemp": "track_temp", "Humidity": "humidity",
            "Rainfall": "rainfall", "WindSpeed": "wind_speed",
        })
        out["rainfall"] = out["rainfall"].astype(float)
    else:
        for c in ["air_temp", "track_temp", "humidity", "rainfall", "wind_speed"]:
            out[c] = np.nan
    return out[LAP_COLUMNS]


def collect(years, max_rounds=24, rounds=None):
    import fastf1

    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(CACHE_DIR, exist_ok=True)
    fastf1.Cache.enable_cache(CACHE_DIR)
    try:
        fastf1.set_log_level("WARNING")
    except Exception:
        pass

    for year in years:
        path = os.path.join(DATA_DIR, f"laps_{year}.csv.gz")
        existing = pd.read_csv(path) if os.path.exists(path) else pd.DataFrame(columns=LAP_COLUMNS)
        done = set(existing["round"].unique()) if len(existing) else set()
        frames = [existing] if len(existing) else []
        wanted = rounds or list(range(1, max_rounds + 1))
        for rnd in wanted:
            if rnd in done:
                continue
            try:
                df = session_laps(year, rnd)
            except Exception as exc:  # missing round, network, etc.
                print(f"  {year} R{rnd}: skipped ({exc.__class__.__name__}: {exc})", flush=True)
                continue
            if df is None:
                continue
            frames.append(df)
            pd.concat(frames, ignore_index=True).to_csv(path, index=False, compression="gzip")
            print(f"  {year} R{rnd} {df['event'].iloc[0]}: {len(df)} laps", flush=True)
        print(f"{year}: saved {path}", flush=True)


def load_laps(years=None):
    """Read every collected lap table (optionally only some years)."""
    if not os.path.isdir(DATA_DIR):
        return pd.DataFrame(columns=LAP_COLUMNS)
    frames = []
    for name in sorted(os.listdir(DATA_DIR)):
        if not (name.startswith("laps_") and name.endswith(".csv.gz")):
            continue
        year = int(name[5:9])
        if years and year not in years:
            continue
        frames.append(pd.read_csv(os.path.join(DATA_DIR, name)))
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(columns=LAP_COLUMNS)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--years", type=int, nargs="+", default=[2023, 2024])
    p.add_argument("--max-rounds", type=int, default=24)
    p.add_argument("--rounds", type=int, nargs="*", default=None, help="only these round numbers")
    args = p.parse_args(argv)
    collect(args.years, args.max_rounds, args.rounds)


if __name__ == "__main__":
    sys.exit(main())
