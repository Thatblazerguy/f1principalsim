"""
Fallback collector: the same lap table as collect.py, built from the public
OpenF1 API (https://openf1.org) instead of FastF1.

FastF1 is the primary source, but the F1 live-timing feed it reads now needs
an F1TV sign-in (`python -m fastf1 auth f1tv`). Without one, run:

    python -m race_intel.collect_openf1 --years 2023 2024

Rows carry the same columns (see collect.LAP_COLUMNS), so features.py and
train.py don't care which collector produced them. Output goes to
data/laps_<year>.csv.gz; finished rounds are skipped on re-runs.
"""

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request

import numpy as np
import pandas as pd

from .collect import DATA_DIR, LAP_COLUMNS

API = "https://api.openf1.org/v1"
PAUSE = 0.45  # stay well under the public rate limit


def get(endpoint, **params):
    url = f"{API}/{endpoint}?{urllib.parse.urlencode(params)}"
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                time.sleep(PAUSE)
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            if e.code == 404:  # OpenF1 answers 404 for "no rows"
                time.sleep(PAUSE)
                return []
            if e.code == 429:
                time.sleep(3 * (attempt + 1))
                continue
            raise
        except Exception:
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"OpenF1 request failed: {url}")


def neutralised_laps(messages):
    """Laps run under a safety car / VSC, from race-control messages."""
    sc, vsc = set(), set()
    open_sc = open_vsc = None
    for m in sorted(messages, key=lambda m: m.get("date") or ""):
        text = (m.get("message") or "").upper()
        lap = m.get("lap_number")
        if lap is None:
            continue
        if "VIRTUAL SAFETY CAR DEPLOYED" in text:
            open_vsc = lap
        elif "VIRTUAL SAFETY CAR ENDING" in text and open_vsc is not None:
            vsc.update(range(open_vsc, lap + 1))
            open_vsc = None
        elif "SAFETY CAR DEPLOYED" in text:
            open_sc = lap
        elif ("SAFETY CAR IN THIS LAP" in text or "SAFETY CAR ENDING" in text) and open_sc is not None:
            sc.update(range(open_sc, lap + 1))
            open_sc = None
    return sc, vsc


def session_laps(year, rnd, session):
    key = session["session_key"]
    laps = pd.DataFrame(get("laps", session_key=key))
    if laps.empty:
        return None
    stints = pd.DataFrame(get("stints", session_key=key))
    drivers = {d["driver_number"]: d for d in get("drivers", session_key=key)}
    weather = pd.DataFrame(get("weather", session_key=key))
    sc, vsc = neutralised_laps(get("race_control", session_key=key))

    laps = laps[laps["lap_number"].notna()].copy()
    laps["start"] = pd.to_datetime(laps["date_start"], utc=True, errors="coerce", format="ISO8601")
    t0 = laps["start"].min()
    laps["lap_time"] = pd.to_numeric(laps["lap_duration"], errors="coerce")
    # Lap-end session time: start + duration (lap 1 often has no duration: next lap's start)
    laps = laps.sort_values(["driver_number", "lap_number"])
    next_start = laps.groupby("driver_number")["start"].shift(-1)
    end = laps["start"] + pd.to_timedelta(laps["lap_time"], unit="s")
    end = end.fillna(next_start)
    laps["session_time"] = (end - t0).dt.total_seconds()

    # Tyres from stints
    laps["compound"] = np.nan
    laps["tyre_life"] = np.nan
    laps["stint"] = np.nan
    laps["pit_in"] = 0
    for _, s in stints.iterrows():
        if pd.isna(s.get("lap_start")) or pd.isna(s.get("lap_end")):
            continue
        m = (laps["driver_number"] == s["driver_number"]) & laps["lap_number"].between(s["lap_start"], s["lap_end"])
        laps.loc[m, "compound"] = str(s.get("compound") or "").upper()
        laps.loc[m, "stint"] = s["stint_number"]
        laps.loc[m, "tyre_life"] = laps.loc[m, "lap_number"] - s["lap_start"] + 1 + (s.get("tyre_age_at_start") or 0)
    # Pit-in lap = last lap of a stint that is followed by another stint
    nxt = laps.groupby("driver_number")["stint"].shift(-1)
    laps.loc[(nxt.notna()) & (nxt != laps["stint"]), "pit_in"] = 1
    laps["pit_out"] = laps["is_pit_out_lap"].fillna(False).astype(int)

    # Race position at the end of each lap: order of crossing the line on that lap
    total = int(laps["lap_number"].max())
    laps["position"] = laps.groupby("lap_number")["session_time"].rank(method="first")

    out = pd.DataFrame({
        "year": year,
        "round": rnd,
        "event": session.get("circuit_short_name") or session.get("location"),
        "driver": laps["driver_number"].map(lambda n: drivers.get(n, {}).get("name_acronym", str(n))),
        "team": laps["driver_number"].map(lambda n: drivers.get(n, {}).get("team_name", "")),
        "lap": laps["lap_number"].astype(float),
        "total_laps": total,
        "position": laps["position"],
        "lap_time": laps["lap_time"],
        "s1": pd.to_numeric(laps["duration_sector_1"], errors="coerce"),
        "s2": pd.to_numeric(laps["duration_sector_2"], errors="coerce"),
        "s3": pd.to_numeric(laps["duration_sector_3"], errors="coerce"),
        "compound": laps["compound"],
        "tyre_life": laps["tyre_life"],
        "fresh_tyre": np.nan,
        "stint": laps["stint"],
        "pit_in": laps["pit_in"],
        "pit_out": laps["pit_out"],
        "sc": laps["lap_number"].isin(sc).astype(int),
        "vsc": laps["lap_number"].isin(vsc).astype(int),
        "yellow": 0,
        "session_time": laps["session_time"],
    })

    if not weather.empty:
        w = weather.copy()
        w["t"] = (pd.to_datetime(w["date"], utc=True, format="ISO8601") - t0).dt.total_seconds()
        w = w.sort_values("t")
        out = pd.merge_asof(
            out.assign(t=lambda d: d["session_time"].fillna(0)).sort_values("t"),
            w[["t", "air_temperature", "track_temperature", "humidity", "rainfall", "wind_speed"]],
            on="t", direction="backward",
        ).sort_values(["driver", "lap"]).drop(columns=["t"]).rename(columns={
            "air_temperature": "air_temp", "track_temperature": "track_temp",
        })
        out["rainfall"] = (pd.to_numeric(out["rainfall"], errors="coerce").fillna(0) > 0).astype(float)
    else:
        for c in ["air_temp", "track_temp", "humidity", "rainfall", "wind_speed"]:
            out[c] = np.nan
    return out[LAP_COLUMNS]


def collect(years, max_rounds=24):
    os.makedirs(DATA_DIR, exist_ok=True)
    for year in years:
        path = os.path.join(DATA_DIR, f"laps_{year}.csv.gz")
        existing = pd.read_csv(path) if os.path.exists(path) else pd.DataFrame(columns=LAP_COLUMNS)
        done = set(existing["round"].unique()) if len(existing) else set()
        frames = [existing] if len(existing) else []
        races = sorted(get("sessions", year=year, session_name="Race"), key=lambda s: s["date_start"])
        for rnd, session in enumerate(races[:max_rounds], start=1):
            if rnd in done:
                continue
            try:
                df = session_laps(year, rnd, session)
            except Exception as exc:
                print(f"  {year} R{rnd}: skipped ({exc})", flush=True)
                continue
            if df is None:
                print(f"  {year} R{rnd}: no laps", flush=True)
                continue
            frames.append(df)
            pd.concat(frames, ignore_index=True).to_csv(path, index=False, compression="gzip")
            print(f"  {year} R{rnd} {df['event'].iloc[0]}: {len(df)} laps", flush=True)
        print(f"{year}: saved {path}", flush=True)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--years", type=int, nargs="+", default=[2023, 2024])
    p.add_argument("--max-rounds", type=int, default=24)
    args = p.parse_args(argv)
    collect(args.years, args.max_rounds)


if __name__ == "__main__":
    sys.exit(main())
