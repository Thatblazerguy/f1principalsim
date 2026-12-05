"""
Train the results models on the Kaggle 1950–2022 results set and add them to
the race-intelligence model the game loads.

    python -m race_intel.train_results [--path DIR]

Models (fitted on 1990–2022; earlier seasons only list the pole sitter in
qualifying, but they still count towards each driver's career starts):

  expectedFinish   ridge regression: where a classified car finishes, as a
                   share of the field, from its car rank (the team's best
                   qualifying position ranked among teams) and the era.
  fromGrid         the same with the grid slot added: what a driver should
                   make of where they started.
  expectedGrid     ridge regression: where the car qualifies from its rank.
  experience       learning curve: a driver's qualifying gap to the teammate
                   (% of lap time) by career starts, estimated within driver
                   (driver fixed effects, teammate's own experience netted
                   out), so it measures how drivers change, not who they are.

The game uses these to grade each race (driver development) and to scale how
fast drivers learn with experience. Held-out metrics use the last 20% of
races by date.
"""

import argparse
import json
import os

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score

from .results_kaggle import load_results
from .train import JS_OUT, JSON_OUT, write_model

FIT_FROM = 1990
EXP_BINS = [0, 5, 10, 20, 40, 60, 100, 150, 200, 400]


def _poly(cr, g=None, modern=None):
    cols = {"car_rank": cr, "car_rank_sq": cr ** 2}
    if g is not None:
        cols.update({"grid": g, "grid_sq": g ** 2, "car_x_grid": cr * g})
    if modern is not None:
        cols["modern"] = modern
    return pd.DataFrame(cols)


def _split(df):
    races = df.drop_duplicates("race_id").sort_values("order").race_id.tolist()
    test = set(races[int(len(races) * 0.8):])
    return df[~df.race_id.isin(test)], df[df.race_id.isin(test)]


def _ridge(name, train, test, X, y):
    m = Ridge(alpha=1.0).fit(X(train), y(train))
    pred = m.predict(X(test))
    field = test["field"].to_numpy() - 1
    resid = (y(train) - m.predict(X(train))) * (train["field"].to_numpy() - 1)
    out = {
        "features": list(X(train).columns),
        "coef": [round(float(c), 6) for c in m.coef_],
        "intercept": round(float(m.intercept_), 6),
        "residualSdPlaces": round(float(np.std(resid)), 3),
        "metrics": {
            "maePlaces": round(float(mean_absolute_error(y(test) * field, pred * field)), 3),
            "r2": round(float(r2_score(y(test), pred)), 3),
            "trainRows": int(len(train)), "testRows": int(len(test)),
        },
    }
    print(f"{name:15s} MAE {out['metrics']['maePlaces']:.2f} places  R² {out['metrics']['r2']:.3f}  "
          f"(sd {out['residualSdPlaces']:.2f}, {len(train)}/{len(test)} rows)")
    return out


def experience_curve(df):
    """Within-driver learning curve from teammate qualifying gaps."""
    q = df[(df.year >= FIT_FROM) & df.quali_time.notna()][["race_id", "car", "driver", "quali_time", "starts_before"]]
    p = q.merge(q, on=["race_id", "car"], suffixes=("", "_m"))
    p = p[p.driver != p.driver_m].copy()
    p["gap"] = (p.quali_time - p.quali_time_m) / p.quali_time_m * 100
    p = p[p.gap.abs() < 3]  # drop wet/crashed sessions and mismatches
    nb = len(EXP_BINS) - 1
    b_me = np.clip(np.searchsorted(EXP_BINS, p.starts_before, side="right") - 1, 0, nb - 1)
    b_mt = np.clip(np.searchsorted(EXP_BINS, p.starts_before_m, side="right") - 1, 0, nb - 1)
    X = np.zeros((len(p), nb))
    X[np.arange(len(p)), b_me] += 1
    X[np.arange(len(p)), b_mt] -= 1
    X = X[:, 1:]  # first bin (rookie) is the reference
    # driver fixed effects: demean within driver
    g = p.driver.to_numpy()
    Xd = X - pd.DataFrame(X).groupby(g).transform("mean").to_numpy()
    yd = p.gap.to_numpy() - pd.Series(p.gap.to_numpy()).groupby(g).transform("mean").to_numpy()
    beta, *_ = np.linalg.lstsq(Xd, yd, rcond=None)
    gap = np.concatenate([[0.0], beta])  # % lap time vs the same driver as a rookie
    counts = np.bincount(b_me, minlength=nb)
    # Improvement still to come at each stage, relative to the best stage reached
    best = np.minimum.accumulate(gap[::-1])[::-1]
    to_come = np.maximum(0, gap - best)
    print("experience     " + "  ".join(f"{EXP_BINS[i]}+:{gap[i]:+.3f}%" for i in range(nb)))
    return {
        "bins": EXP_BINS[:-1],
        "gapPct": [round(float(v), 4) for v in gap],
        "improvementToComePct": [round(float(v), 4) for v in to_come],
        "pairs": int(len(p)), "rowsPerBin": [int(c) for c in counts],
    }


def train_results(path=None):
    df = load_results(path, refresh=bool(path))
    m = df[(df.year >= FIT_FROM) & df.grid.notna() & df.car_rank.notna() & (df.teams > 1) & (df.field > 1)].copy()
    m["cr"] = (m.car_rank - 1) / (m.teams - 1)
    m["g"] = ((m.grid - 1) / (m.field - 1)).clip(0, 1)
    m["modern"] = (m.year >= 2010).astype(float)
    # Finishing share among the cars that were classified, so attrition (which
    # differs between real races and the game) doesn't shift the expectation
    m["n_cls"] = m.groupby("race_id")["classified"].transform("sum")
    fin = m[(m.classified == 1) & (m.n_cls > 1)].copy()
    fin["fr"] = ((fin.finish - 1) / (fin.n_cls - 1)).clip(0, 1)
    fin["field"] = fin["n_cls"]
    tr, te = _split(fin)
    expected_finish = _ridge("expectedFinish", tr, te, lambda d: _poly(d.cr, modern=d.modern), lambda d: d.fr)
    from_grid = _ridge("fromGrid", tr, te, lambda d: _poly(d.cr, d.g, d.modern), lambda d: d.fr)
    trg, teg = _split(m)
    expected_grid = _ridge("expectedGrid", trg, teg, lambda d: _poly(d.cr), lambda d: d.g)
    classified = m.groupby(pd.cut(m.cr, [-0.01, 0.25, 0.5, 0.75, 1.0]), observed=False)["classified"].mean()
    modern_cls = m[m.modern == 1].classified.mean()
    return {
        "version": 1,
        "source": {
            "dataset": "kaggle:rprkh15/f1-race-and-qualifying-data",
            "years": [int(df.year.min()), int(df.year.max())], "fitFrom": FIT_FROM,
            "races": int(df.race_id.nunique()), "entries": int(len(df)), "drivers": int(df.driver.nunique()),
            "fittedRaces": int(m.race_id.nunique()),
        },
        "units": "share of the field: 0 = first, 1 = last (finish models: among classified cars); modern = 1 for 2010 onward",
        "expectedFinish": expected_finish,
        "fromGrid": from_grid,
        "expectedGrid": expected_grid,
        "classifiedRate": {"modern": round(float(modern_cls), 3),
                            "byCarRankQuartile": [round(float(v), 3) for v in classified.tolist()]},
        "experience": experience_curve(df),
    }


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--path", default=None, help="folder of an already downloaded copy of the dataset")
    a = p.parse_args(argv)
    results = train_results(a.path)
    with open(JSON_OUT) as f:
        model = json.load(f)
    model["results"] = results
    write_model(model)
    print(f"wrote {os.path.relpath(JSON_OUT)} and {os.path.relpath(JS_OUT)}")


if __name__ == "__main__":
    main()
