"""
Train the race-intelligence models and export them for the game.

    python -m race_intel.train            # uses every data/laps_*.csv.gz

Supervised and deliberately small: logistic regressions (pit, undercut,
overtake, weather) and per-compound ridge regressions (tyre degradation).
They are fast enough to run every lap for every car in the browser, and each
prediction can be explained term by term. Evaluation holds out whole races
(the last 20% by date), so test scores are on events the model never saw.

Writes:
    strategy_ml/models/race_intel_model.json   (served by serve.py)
    data/raceIntelModel.js                     (bundled with the game)
"""

import argparse
import datetime as dt
import json
import os
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import brier_score_loss, log_loss, mean_absolute_error, r2_score, roc_auc_score
from sklearn.preprocessing import StandardScaler

from . import MODEL_VERSION
from .collect import ROOT, load_laps
from .features import DRY, degradation_set, overtake_set, pit_set, prepare, undercut_set, weather_set

REPO = os.path.dirname(ROOT)
JSON_OUT = os.path.join(ROOT, "models", "race_intel_model.json")
JS_OUT = os.path.join(REPO, "data", "raceIntelModel.js")

# feature name → plain-language label used in the game's explanations
LABELS = {
    "life_frac": "tyre age vs normal stint", "over_life": "tyres past their normal life",
    "laps_left_frac": "share of race left", "position_norm": "track position",
    "gap_ahead_c": "gap to car ahead", "gap_behind_c": "gap to car behind",
    "sc": "safety car", "vsc": "virtual safety car", "needs_compound": "second compound still owed",
    "can_reach_end": "tyres can reach the flag", "rain": "rain", "wrong_tyre": "wrong tyre for conditions",
    "soft": "on softs", "medium": "on mediums", "ahead_pitted": "car ahead just pitted",
    "gap": "gap to car ahead", "tyre_age_delta": "tyre age advantage", "ahead_life_frac": "rival's tyre age",
    "overtake_index": "how easy the track is to pass on", "pace_delta": "pace advantage",
    "softness_delta": "softer compound", "drs": "within DRS range", "humidity": "humidity",
    "track_temp": "track temperature", "air_temp": "air temperature",
}

PIT_FEATURES = ["life_frac", "over_life", "laps_left_frac", "position_norm", "gap_ahead_c", "gap_behind_c",
                "sc", "vsc", "needs_compound", "can_reach_end", "rain", "wrong_tyre", "soft", "medium", "ahead_pitted"]
UNDERCUT_FEATURES = ["gap", "tyre_age_delta", "ahead_life_frac", "life_frac", "overtake_index", "laps_left_frac"]
OVERTAKE_FEATURES = ["gap_ahead", "pace_delta", "tyre_age_delta", "softness_delta", "drs", "overtake_index", "rain"]
WEATHER_FEATURES = ["rain", "humidity", "track_temp", "air_temp"]


def split_races(df, test_frac=0.2):
    races = sorted(df["race"].unique())
    n_test = max(1, int(round(len(races) * test_frac)))
    test = set(races[-n_test:])
    return df[~df["race"].isin(test)], df[df["race"].isin(test)], sorted(test)


def best_threshold(y, p):
    """Threshold maximising F1 (used for yes/no calls such as 'box now')."""
    best = (0.5, -1)
    for t in np.linspace(0.05, 0.9, 86):
        pred = p >= t
        tp = np.sum(pred & (y == 1)); fp = np.sum(pred & (y == 0)); fn = np.sum(~pred & (y == 1))
        f1 = 2 * tp / max(1, 2 * tp + fp + fn)
        if f1 > best[1]:
            best = (float(t), float(f1))
    return best


def fit_logistic(name, df, features, class_weight=None, min_rows=80):
    df = df.dropna(subset=features + ["label"])
    if len(df) < min_rows or df["label"].nunique() < 2:
        print(f"  {name}: not enough data ({len(df)} rows)")
        return None
    train, test, test_races = split_races(df)
    if test["label"].nunique() < 2:
        train, test = df, df  # tiny datasets: report in-sample, flagged below
        test_races = []
    scaler = StandardScaler().fit(train[features])
    clf = LogisticRegression(C=1.0, max_iter=2000, class_weight=class_weight)
    clf.fit(scaler.transform(train[features]), train["label"])
    p_train = clf.predict_proba(scaler.transform(train[features]))[:, 1]
    p_test = clf.predict_proba(scaler.transform(test[features]))[:, 1]
    thr, f1_train = best_threshold(train["label"].values, p_train)
    _, f1_test = best_threshold(test["label"].values, p_test) if len(test) else (thr, 0)
    metrics = {
        "rows_train": int(len(train)), "rows_test": int(len(test)), "test_races": test_races,
        "base_rate": round(float(df["label"].mean()), 4),
        "auc": round(float(roc_auc_score(test["label"], p_test)), 3),
        "log_loss": round(float(log_loss(test["label"], p_test, labels=[0, 1])), 4),
        "brier": round(float(brier_score_loss(test["label"], p_test)), 4),
        "f1_at_threshold": round(f1_test, 3),
        "in_sample": not test_races,
    }
    print(f"  {name}: AUC {metrics['auc']}  log-loss {metrics['log_loss']}  base rate {metrics['base_rate']}  "
          f"({metrics['rows_train']} train / {metrics['rows_test']} test rows)")
    return {
        "type": "logistic",
        "features": [{"name": f, "label": LABELS.get(f, f), "mean": round(float(m), 6), "scale": round(float(s), 6)}
                     for f, m, s in zip(features, scaler.mean_, scaler.scale_)],
        "coef": [round(float(c), 6) for c in clf.coef_[0]],
        "intercept": round(float(clf.intercept_[0]), 6),
        "threshold": round(thr, 3),
        "metrics": metrics,
    }


def fit_degradation(deg):
    """Seconds lost vs the start of the stint: a·age + b·age² + c·age·(track temp − 35 °C), per compound."""
    out = {}
    train, test, _ = split_races(deg)
    for comp in DRY:
        tr, te = train[train["compound"] == comp], test[test["compound"] == comp]
        if len(tr) < 200:
            continue
        def X(x):
            return np.column_stack([x["age"], x["age"] ** 2, x["age"] * x["track_temp_c"]])
        reg = Ridge(alpha=1.0, fit_intercept=True).fit(X(tr), tr["loss"])
        pred = reg.predict(X(te)) if len(te) else np.array([])
        resid = tr["loss"] - reg.predict(X(tr))
        out[comp.capitalize()] = {
            "a": round(float(reg.coef_[0]), 6), "b": round(float(reg.coef_[1]), 6), "c": round(float(reg.coef_[2]), 6),
            "intercept": round(float(reg.intercept_), 6),
            "sigma": round(float(resid.std()), 4),
            "typical_stint": round(float(tr.groupby(["race", "driver", "stint"])["age"].max().quantile(0.85)), 1),
            "metrics": {
                "rows_train": int(len(tr)), "rows_test": int(len(te)),
                "mae": round(float(mean_absolute_error(te["loss"], pred)), 4) if len(te) else None,
                "r2": round(float(r2_score(te["loss"], pred)), 3) if len(te) > 1 else None,
            },
        }
        m = out[comp.capitalize()]
        print(f"  degradation {comp}: {m['a']:+.4f}s/lap  {m['b']:+.5f}s/lap²  MAE {m['metrics']['mae']}  "
              f"({m['metrics']['rows_train']} laps)")
    return out


def write_model(model):
    """Write the served JSON and the copy bundled with the game."""
    os.makedirs(os.path.dirname(JSON_OUT), exist_ok=True)
    with open(JSON_OUT, "w") as f:
        json.dump(model, f, indent=1)
    res = model.get("results", {}).get("source")
    with open(JS_OUT, "w") as f:
        f.write("// Generated by strategy_ml/race_intel/train.py (and train_results.py): do not edit by hand.\n")
        f.write(f"// Strategy: {model['source']['races']} races, {model['source']['laps']} laps, trained {model['trainedAt']}.\n")
        if res:
            f.write(f"// Results: {res['races']} races, {res['entries']} entries ({res['years'][0]}–{res['years'][1]}, {res['dataset']}).\n")
        f.write("export const RACE_INTEL_MODEL = ")
        json.dump(model, f, separators=(",", ":"))
        f.write(";\n")


def train(years=None):
    laps = load_laps(years)
    if laps.empty:
        print("No lap data. Run `python -m race_intel.collect` (FastF1) or `python -m race_intel.collect_openf1` first.")
        return None
    d = prepare(laps)
    print(f"{d['race'].nunique()} races, {len(d)} laps")

    model = {
        "version": MODEL_VERSION,
        "trainedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": {"races": int(d["race"].nunique()), "laps": int(len(d)),
                   "years": sorted(int(y) for y in d["year"].unique())},
        # Real-world spread of the track overtaking index, so the game can map its
        # own 0–1 "overtaking difficulty" onto the same scale
        "overtakeIndexRange": [round(float(q), 4) for q in d.groupby("race")["overtake_index"].first().quantile([0.1, 0.9])],
        "degradation": fit_degradation(degradation_set(d)),
        "pit": fit_logistic("pit", pit_set(d), PIT_FEATURES),
        "undercut": fit_logistic("undercut", undercut_set(d), UNDERCUT_FEATURES, min_rows=40),
        "overtake": fit_logistic("overtake", overtake_set(d), OVERTAKE_FEATURES),
        "weather": fit_logistic("weather", weather_set(d), WEATHER_FEATURES, class_weight="balanced"),
    }
    # keep the results models (train_results.py) if they were trained before
    if os.path.exists(JSON_OUT):
        with open(JSON_OUT) as f:
            prev = json.load(f)
        if "results" in prev:
            model["results"] = prev["results"]
    write_model(model)
    print(f"wrote {JSON_OUT}\nwrote {JS_OUT}")
    return model


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--years", type=int, nargs="*", default=None)
    args = p.parse_args(argv)
    return 0 if train(args.years) else 1


if __name__ == "__main__":
    sys.exit(main())
