"""
Optional race-intelligence service (Python standard library only at runtime;
numpy/pandas are not needed to serve).

    python -m race_intel.serve --port 8765

The game works without it: it ships the same models in data/raceIntelModel.js
and falls back to its rule-based AI if no model is loaded at all. When the
service is running and VITE_RACE_INTEL_URL points at it, the game:

  GET  /health        → { ok, version, trainedAt }
  GET  /v1/model      → the latest trained model (hot-swapped in the browser,
                        so retraining doesn't need a frontend rebuild)
  POST /v1/brief      → pre-race brief: tyre behaviour per compound, stint
                        lengths and the weather call, with confidence
  POST /v1/predict    → { kind: pit|undercut|overtake|weather, inputs: {...} }
                        → probability, call, confidence and reasons

Predictions use the same maths as game/ai/raceIntelligence.js.
"""

import argparse
import json
import math
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # strategy_ml/
MODEL_PATH = os.path.join(ROOT, "models", "race_intel_model.json")
DRY = ["Soft", "Medium", "Hard"]


def load_model(path=MODEL_PATH):
    with open(path) as f:
        return json.load(f)


def predict_logistic(spec, inputs, threshold=None, offset=0.0):
    z = spec["intercept"] + offset
    contribs = []
    for f, c in zip(spec["features"], spec["coef"]):
        x = inputs.get(f["name"])
        x = f["mean"] if not isinstance(x, (int, float)) else x
        e = c * (x - f["mean"]) / (f["scale"] or 1)
        z += e
        contribs.append({"label": f["label"], "effect": round(e, 3), "direction": "for" if e > 0 else "against"})
    p = 1 / (1 + math.exp(-z))
    thr = spec.get("threshold", 0.5) if threshold is None else threshold
    span = (1 - thr) if p >= thr else thr
    certainty = min(1.0, abs(p - thr) / max(0.05, span))
    skill = min(1.0, max(0.0, (spec.get("metrics", {}).get("auc", 0.7) - 0.5) * 2))
    confidence = round((0.35 + 0.65 * certainty) * skill, 2)
    reasons = sorted([c for c in contribs if abs(c["effect"]) > 0.05], key=lambda c: -abs(c["effect"]))[:3]
    return {"p": round(p, 3), "threshold": thr, "call": p >= thr, "confidence": confidence, "reasons": reasons}


def degradation(model, compound, age, track_temp=35, wear_mult=1.0, track_wear=1.0):
    m = model.get("degradation", {}).get(compound)
    if not m:
        return None
    raw = m["a"] * age + m["b"] * age * age + m["c"] * age * (track_temp - 35)
    loss = max(raw, 0.01 * age) * wear_mult * track_wear
    return {"loss": round(loss, 2), "perLap": round(loss / max(1, age), 3), "sigma": m["sigma"], "typicalStint": m["typical_stint"]}


def brief(model, body):
    track = body.get("track") or {}
    driver = body.get("driver") or {}
    is_wet = bool(body.get("isWet"))
    track_temp = float(body.get("trackTemp", 35))
    wear_mult = min(1.35, max(0.7, 1 + (85 - float(driver.get("tyre", 85))) * 0.012))
    track_wear = float(track.get("tyreWear", 1))
    compounds = []
    for c in DRY:
        m = model.get("degradation", {}).get(c)
        if not m:
            continue
        d10 = degradation(model, c, 10, track_temp, wear_mult, track_wear)
        compounds.append({
            "compound": c, "lossAfter10": d10["loss"], "perLap": d10["perLap"],
            "stintLaps": max(6, round((m["typical_stint"] or 20) / (wear_mult * track_wear))), "sigma": m["sigma"],
        })
    weather = None
    if model.get("weather"):
        weather = predict_logistic(model["weather"], {
            "rain": 1 if is_wet else 0, "humidity": 85 if is_wet else 50,
            "track_temp": track_temp, "air_temp": track_temp - 10,
        })
    return {"source": "service", "compounds": compounds, "weather": weather}


class Handler(BaseHTTPRequestHandler):
    model = None
    allow_origin = "*"

    def _send(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", self.allow_origin)
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):  # CORS preflight from the Vite dev server
        self._send(204, {})

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 64_000:
            raise ValueError("request too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        m = self.model
        if self.path == "/health":
            return self._send(200, {"ok": True, "version": m.get("version"), "trainedAt": m.get("trainedAt")})
        if self.path == "/v1/model":
            return self._send(200, m)
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        try:
            body = self._body()
        except Exception as exc:
            return self._send(400, {"error": str(exc)})
        m = self.model
        if self.path == "/v1/brief":
            return self._send(200, brief(m, body))
        if self.path == "/v1/predict":
            kind = body.get("kind")
            spec = m.get(kind) if kind in ("pit", "undercut", "overtake", "weather") else None
            if not spec:
                return self._send(400, {"error": "kind must be pit, undercut, overtake or weather"})
            return self._send(200, predict_logistic(spec, body.get("inputs") or {}))
        return self._send(404, {"error": "not found"})

    def log_message(self, fmt, *args):  # quiet by default
        pass


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--model", default=MODEL_PATH)
    p.add_argument("--allow-origin", default="*", help="CORS origin, e.g. https://your-game.vercel.app")
    args = p.parse_args(argv)
    Handler.model = load_model(args.model)
    Handler.allow_origin = args.allow_origin
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"race intelligence service on http://{args.host}:{args.port} (model trained {Handler.model.get('trainedAt')})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
