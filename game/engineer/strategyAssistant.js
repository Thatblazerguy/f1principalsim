/**
 * strategyAssistant.js: the live race strategy desk.
 *
 * Sits next to the existing RaceEngineer (which runs the radio and the
 * one-click calls) and adds:
 *   - a read of every car (rivalIntel.js)
 *   - threat / opportunity detection (threats.js)
 *   - option comparison for our cars (decisionLab.js)
 *   - recommendations with situation, threat, action, why and risk, plus a
 *     confidence level
 *   - alerts that only fire when something changes meaningfully, escalate
 *     instead of repeating, and resolve themselves when the threat is gone
 *
 * The assistant never changes a car on its own. The optional automation
 * settings (off by default) let it carry out cover stops or safety-car stops
 * it rates as critical.
 */

import { tyreLife, pitLossOf, DRIVE_MODES, COMPOUNDS } from "../paceModel.js";
import { getCircuitIntel } from "../strategy/circuitIntel.js";
import { RaceObserver, readCar, teamStrategies, gapSeconds, correctedLap } from "./rivalIntel.js";
import { evaluateOptions, simulateOptions, compoundOptions } from "./decisionLab.js";
import {
  undercutThreat, undercutChance, coverCall, overcutChance, overcutThreat, neutralResponse, paceCall, trackPositionCall, gapTrend,
} from "./threats.js";
import { BASIS, confidenceFrom, lastName, carCode, round1, round2, lapsText, fact, median, owesCompound } from "./common.js";

export const SEVERITY = { info: 0, advice: 1, warning: 2, critical: 3 };
const SEV_NAME = ["info", "advice", "warning", "critical"];
const MAX_ALERTS = 5;
const REARM_LAPS = 3; // a resolved alert can't come back at the same level for this many laps

/** Map a decision-lab option id to the strategy model's action ids, for an agreement check. */
const MODEL_EQUIV = { pit_now: ["box_0"], pit_2: ["box_2"], extend_5: ["box_4", "box_7"], no_stop: ["no_stop"] };

export class StrategyAssistant {
  constructor(engine, { engineer = null, playerTeam = null, automation = {} } = {}) {
    this.engine = engine;
    this.engineer = engineer;
    this.observer = new RaceObserver(engine);
    this.playerTeam = playerTeam || engine.cars.find((c) => c.isPlayer)?.team?.name || null;
    this.automation = { cover: false, safetyCar: false, ...automation };
    this.alerts = new Map();
    this.resolved = new Map(); // key -> { lap, severity }
    this.log = [];
    this.applied = new Set();
    this.version = 0;
    this.state = null;
    this.key = null;
    this.gapLog = {};
    this.preStop = {};
    this.lastStatus = {};
    this.lastLaps = {};
    this.sims = {};
    this.circuit = getCircuitIntel(engine.track);
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  /** Call after engine ticks. Cheap when nothing needs recomputing. */
  update() {
    const e = this.engine;
    if (!e?.cars?.length) return;
    this.observer.observe();
    this.trackStops();
    this.trackGaps();
    if (e.raceCompleted) {
      if (this.state && !this.state.finished) { this.state = { ...this.state, finished: true }; this.version++; }
      return;
    }
    const leader = e.cars.find((c) => !c.retired);
    if (!leader) return;
    const ours = e.cars.filter((c) => c.isPlayer);
    const key = [
      Math.floor(leader.distance * 3), e.neutralisation || "-",
      e.cars.reduce((s, c) => s + c.stops, 0),
      e.cars.map((c) => (c.pitStopStatus === "None" ? 0 : c.pitStopStatus[0])).join(""),
      ours.map((c) => `${c.driverMode}${c.retired ? "x" : ""}`).join(","),
    ].join("|");
    if (key === this.key) return;
    this.key = key;
    this.analyse();
  }

  getState() { return this.state; }

  setAutomation(patch) {
    this.automation = { ...this.automation, ...patch };
    this.key = null;
    this.version++;
  }

  dismiss(alertId) {
    const a = [...this.alerts.values()].find((x) => x.id === alertId);
    if (!a) return;
    this.alerts.delete(a.key);
    this.resolved.set(a.key, { lap: this.lap(), severity: a.severity });
    this.log.unshift({ ...a, status: "dismissed", endLap: this.lap() });
    this.publish();
  }

  /** Monte Carlo check of the pit options for one car (cached for the lap). */
  simulate(carId, { rollouts = 24 } = {}) {
    const lap = this.lap();
    const rec = this.state?.cars?.find((c) => c.carId === carId)?.recs?.find((r) => r.rivalId);
    const cached = this.sims[carId];
    if (cached && cached.lap === lap) return cached.result;
    const result = simulateOptions(this.engine, carId, { rollouts, rivalId: rec?.rivalId || null, seed: (this.engine.seed || 1) + lap });
    this.sims[carId] = { lap, result };
    this.version++;
    return result;
  }

  getSimulation(carId) {
    const s = this.sims[carId];
    return s && s.lap === this.lap() ? s.result : null;
  }

  /** Observed race pace per team: median fuel-corrected green lap over each car's last 6 clean laps. */
  observedTeamPace() {
    const e = this.engine;
    const byTeam = new Map();
    e.cars.forEach((c) => {
      const laps = this.observer.greenLaps(c.id, { max: 6 }).filter((o) => o.gapAhead == null || o.gapAhead > 1.6);
      if (laps.length < 3) return;
      const pace = median(laps.map((o) => correctedLap(o.time, o.lap, e.totalLaps) - (tyreCorrection(c, o))));
      if (!byTeam.has(c.team.name)) byTeam.set(c.team.name, []);
      byTeam.get(c.team.name).push({ id: c.id, pace, laps: laps.length });
    });
    return [...byTeam.entries()].map(([team, cars]) => ({ team, pace: Math.min(...cars.map((x) => x.pace)), cars, laps: cars.reduce((s, x) => s + x.laps, 0) }));
  }

  /** Log for the post-race debrief (small: saved with the race). */
  exportLog() {
    const all = [...this.alerts.values(), ...this.log];
    const seen = new Set();
    return all.filter((a) => (seen.has(a.id) ? false : seen.add(a.id))).sort((a, b) => a.lap - b.lap).slice(-24).map((a) => ({
      lap: a.lap, type: a.type, car: a.carId, rival: a.rival || null, severity: a.severityName, title: a.title, applied: !!a.applied,
    }));
  }

  // ─── Bookkeeping ───────────────────────────────────────────────────────────

  lap() {
    const leader = this.engine.cars.find((c) => !c.retired);
    return leader ? leader.lap : this.engine.totalLaps;
  }

  /** Gap of every car to each of ours at the moment it starts a stop (for cover / overcut maths). */
  trackStops() {
    const e = this.engine;
    const ours = e.cars.filter((c) => c.isPlayer && !c.retired);
    e.cars.forEach((c) => {
      const prev = this.lastStatus[c.id] || "None";
      const now = c.pitStopStatus;
      if ((prev === "None" || prev === "OutLap") && (now === "InLap" || now === "Pitting")) {
        ours.forEach((u) => {
          if (u === c) {
            // We are stopping: remember the gap to every car near us
            e.cars.forEach((r) => {
              if (r === u || r.retired) return;
              const g = e.cars.indexOf(r) > e.cars.indexOf(u) ? gapSeconds(e, u, r) : -gapSeconds(e, r, u);
              if (Math.abs(g) < 6) this.preStop[`${u.id}|self|${r.id}`] = { gap: g, lap: u.lap };
            });
            return;
          }
          // + = they were behind us
          const g = e.cars.indexOf(c) > e.cars.indexOf(u) ? gapSeconds(e, u, c) : -gapSeconds(e, c, u);
          this.preStop[`${u.id}|${c.id}`] = { gap: g, lap: c.lap, stops: c.stops };
        });
      }
      this.lastStatus[c.id] = now;
    });
  }

  /** Once per completed lap of each of our cars: gaps to the cars around it. */
  trackGaps() {
    const e = this.engine;
    e.cars.filter((c) => c.isPlayer && !c.retired).forEach((u) => {
      const n = u.lapTimes.length;
      if (this.lastLaps[u.id] === n) return;
      this.lastLaps[u.id] = n;
      const i = e.cars.indexOf(u);
      const log = this.gapLog[u.id] || (this.gapLog[u.id] = {});
      e.cars.slice(Math.max(0, i - 3), i + 4).forEach((r) => {
        if (r === u || r.retired) return;
        const g = e.cars.indexOf(r) > i ? gapSeconds(e, u, r) : gapSeconds(e, r, u);
        const arr = log[r.id] || (log[r.id] = []);
        // A stop resets the trend
        if (arr.length && arr[arr.length - 1].stops !== r.stops + u.stops) arr.length = 0;
        arr.push({ lap: n, gap: g, stops: r.stops + u.stops });
        if (arr.length > 6) arr.shift();
      });
    });
  }

  preStopGap(usId, rivalId, maxAge = 3) {
    const p = this.preStop[`${usId}|${rivalId}`];
    return p && this.lap() - p.lap <= maxAge ? p.gap : null;
  }

  // ─── Analysis ──────────────────────────────────────────────────────────────

  analyse() {
    const e = this.engine;
    const ours = e.cars.filter((c) => c.isPlayer).sort((a, b) => a.team.drivers.indexOf(a.driver) - b.team.drivers.indexOf(b.driver) || a.gridPos - b.gridPos);
    const lead = ours.filter((c) => !c.retired).sort((a, b) => e.cars.indexOf(a) - e.cars.indexOf(b))[0] || null;
    const reads = e.cars.map((c) => readCar(e, this.observer, c, { us: lead, playerTeam: this.playerTeam }));
    const readOf = (id) => reads.find((r) => r.id === id);

    const cars = ours.map((car) => {
      if (car.retired || car.distance >= e.totalLaps) {
        return { carId: car.id, driver: car.driver.name, code: carCode(car.driver.name), position: e.cars.indexOf(car) + 1, retired: car.retired, finished: !car.retired, recs: [] };
      }
      return this.analyseCar(car, readOf);
    });

    // Candidate alerts → active alerts (dedupe, escalate, resolve)
    const lap = this.lap();
    const candidates = cars.flatMap((c) => c.recs || []).filter((r) => r.severity >= SEVERITY.advice && r.alert !== false);
    const live = new Set();
    candidates.forEach((r) => {
      live.add(r.key);
      const existing = this.alerts.get(r.key);
      if (existing) {
        const escalated = r.severity > existing.severity;
        this.alerts.set(r.key, { ...existing, ...r, id: existing.id, lap: existing.lap, updatedLap: lap, escalated: escalated || existing.escalated, flash: escalated ? lap : existing.flash, applied: existing.applied });
        return;
      }
      const prior = this.resolved.get(r.key);
      if (prior && lap - prior.lap < REARM_LAPS && r.severity <= prior.severity) return; // don't nag
      this.alerts.set(r.key, { ...r, id: `${r.key}@${lap}`, lap, updatedLap: lap, flash: lap, status: "active" });
    });
    [...this.alerts.values()].forEach((a) => {
      if (live.has(a.key)) return;
      this.alerts.delete(a.key);
      this.resolved.set(a.key, { lap, severity: a.severity });
      this.log.unshift({ ...a, status: "resolved", endLap: lap });
    });
    if (this.log.length > 40) this.log.length = 40;

    this.automate(cars);
    this.cars = cars;
    this.reads = reads;
    this.publish();
  }

  publish() {
    const e = this.engine;
    const leader = e.cars.find((c) => !c.retired);
    this.version++;
    this.state = {
      version: this.version,
      lap: leader?.lap ?? e.totalLaps,
      totalLaps: e.totalLaps,
      neutralisation: e.neutralisation,
      isWet: e.isWet,
      cars: this.cars || [],
      rivals: this.reads || [],
      teams: teamStrategies(e, this.reads || []),
      // Only the most important few are shown; the rest stay tracked (no churn)
      alerts: [...this.alerts.values()].sort((a, b) => b.severity - a.severity || b.lap - a.lap).slice(0, MAX_ALERTS),
      alertCount: this.alerts.size,
      log: this.log.slice(0, 20),
      automation: { ...this.automation },
      circuit: {
        undercutSuccess: this.circuit?.calibration?.undercutSuccess ?? null,
        scRate: this.circuit?.calibration?.scRate ?? null,
        historical: !!this.circuit?.historical,
        event: this.circuit?.event || null,
      },
      overtakeThreshold: round2(0.3 + (e.overtakingDifficulty ?? 0.5)),
      finished: e.raceCompleted,
    };
  }

  analyseCar(car, readOf) {
    const e = this.engine;
    const idx = e.cars.indexOf(car);
    const position = idx + 1;
    const lap = this.lap();
    const life = tyreLife(car.profile, car.tireCompound);
    const brief = this.engineer?.getBriefing?.(car.id) || null;
    const recs = [];
    // Rivals only: our own team-mate is handled by team orders, never flagged as a threat
    const near = (from, to) => e.cars.slice(Math.max(0, from), Math.max(0, to)).filter((c) => !c.retired && c.distance < e.totalLaps && c.team !== car.team && c.team?.name !== car.team?.name);
    const behind = near(idx + 1, idx + 4);
    const ahead = near(idx - 3, idx).reverse();
    const trendOf = (rid) => gapTrend(this.gapLog[car.id]?.[rid]);
    const undercutRate = this.circuit?.calibration?.undercutSuccess ?? null;
    const inCycle = car.pitStopStatus === "InLap" || car.pitStopStatus === "Pitting";

    // Primary rival for the option table: the strongest threat behind, else the car ahead
    const threats = behind.map((r) => undercutThreat(e, car, r, { read: readOf(r.id), trend: trendOf(r.id), circuitUndercut: undercutRate })).filter(Boolean)
      .sort((a, b) => b.intent * (b.feasible ? 1 : 0.4) - a.intent * (a.feasible ? 1 : 0.4));
    const chances = ahead.slice(0, 1).map((r) => undercutChance(e, car, r, { read: readOf(r.id) })).filter(Boolean);
    const primaryRival = threats[0]?.rivalId || chances[0]?.rivalId || ahead[0]?.id || behind[0]?.id || null;
    const ev = inCycle ? null : evaluateOptions(e, car.id, { rivalId: primaryRival });
    const modelBest = brief?.strategyModel?.best?.id || null;
    const agrees = (optId) => (modelBest ? (MODEL_EQUIV[optId] || []).includes(modelBest) : null);
    const opt = (id) => ev?.options?.find((o) => o.id === id) || null;
    const noise = (laps) => (car.profile.noiseSigma || 0.2) * Math.sqrt(Math.max(1, laps)) + 0.3;
    const ourRead = readOf(car.id);
    const ctx = { car, position, life, lap, ev, ourRead };

    // ── Safety car / VSC ────────────────────────────────────────────────────
    const nr = !inCycle ? neutralResponse(e, car) : null;
    if (nr && !nr.tooLate && !nr.tooEarly) recs.push(this.recNeutral(ctx, nr, opt, agrees, noise));

    // ── Cover a rival that has just boxed from behind ───────────────────────
    behind.concat(near(idx + 1, idx + 6)).forEach((r) => {
      if (recs.some((x) => x.rivalId === r.id && x.type === "cover")) return;
      const cv = coverCall(e, car, r, { preStopGap: this.preStopGap(car.id, r.id) });
      // Only a threat if responding a lap later could leave them (nearly) ahead
      if (cv && cv.deficit > -0.6) recs.push(this.recCover(ctx, cv, opt, agrees, noise));
    });

    // ── Undercut threats from behind ────────────────────────────────────────
    const t = threats.find((x) => x.feasible && x.intent >= 0.42) || null;
    if (t && !recs.some((x) => x.type === "cover" && x.rivalId === t.rivalId)) recs.push(this.recUndercutThreat(ctx, t, opt, agrees, noise));

    // ── Our undercut on the car ahead ───────────────────────────────────────
    const ch = chances[0];
    if (ch && !nr) recs.push(this.recUndercutChance(ctx, ch, opt, agrees, noise));

    // ── Car ahead has pitted: overcut or respond ────────────────────────────
    near(idx - 6, idx + 6).forEach((r) => {
      if (r === car) return;
      const g = this.preStopGap(car.id, r.id);
      if (g == null || g >= 0) return; // only cars that were ahead (negative = they were ahead)
      const oc = overcutChance(e, car, r, { preStopGap: -g });
      if (oc) recs.push(this.recOvercut(ctx, oc, noise));
    });

    // ── We pitted: is someone staying out to overcut us? ────────────────────
    near(idx - 4, idx + 5).forEach((r) => {
      if (r === car) return;
      const p = this.preStop[`${car.id}|self|${r.id}`];
      if (!p || lap - p.lap > 3) return;
      const ot = overcutThreat(e, car, r, { usPreStopGap: p.gap });
      if (ot && ot.margin < 0.8) recs.push(this.recOvercutThreat(ctx, ot, noise));
    });

    // ── Track position vs fresher tyres ─────────────────────────────────────
    near(idx + 1, idx + 5).forEach((r) => {
      const tp = trackPositionCall(e, car, r);
      if (tp) recs.push(this.recTrackPosition(ctx, tp, opt));
    });

    // ── Pit plan and compound ───────────────────────────────────────────────
    if (ev?.best && !nr) {
      const planRec = this.recPlan(ctx, ev, brief, agrees, noise);
      if (planRec) recs.push(planRec);
    }

    // ── Pace: push / maintain / conserve ────────────────────────────────────
    const lapsToStop = ev?.best ? (ev.best.k === null ? ev.lapsLeft : ev.best.k + 1) : Math.max(0, e.totalLaps - Math.floor(car.distance));
    const threatBehind = recs.some((r) => ["undercut-threat", "overcut-threat"].includes(r.type) && r.severity >= SEVERITY.warning);
    const aheadCar = ahead[0];
    const targetAhead = aheadCar && gapSeconds(e, aheadCar, car) < 2.5 ? lastName(aheadCar.driver.name) : null;
    const pc = !inCycle && !e.neutralisation ? paceCall(e, car, { lapsToStop, threatBehind, targetAhead }) : null;
    if (pc && pc.mode !== "Balanced") recs.push(this.recPace(ctx, pc, noise));

    recs.sort((a, b) => b.severity - a.severity || (b.confidence?.value ?? 0) - (a.confidence?.value ?? 0));
    const comp = !inCycle && ev?.best?.k != null ? compoundOptions(e, car) : [];
    return {
      carId: car.id,
      driver: car.driver.name,
      code: carCode(car.driver.name),
      position,
      compound: car.tireCompound,
      tyreAge: car.tyreAge,
      stintLaps: ourRead?.stintLaps ?? 0,
      life,
      wearPct: car.tireWear,
      stops: car.stops,
      owes: owesCompound(car.usedCompounds, e.isWet),
      pitStatus: car.pitStopStatus,
      mode: car.driverMode,
      evaluation: ev,
      compounds: comp,
      recs,
      top: recs[0] || null,
      modelBest,
      observedDeg: ourRead?.observedDeg ?? null,
      modelDeg: ourRead?.modelDeg ?? null,
    };
  }

  // ─── Recommendation builders ───────────────────────────────────────────────

  base(ctx, type, rivalId, severity, extra) {
    const key = `${type}:${ctx.car.id}:${rivalId || ""}`;
    return { key, type, carId: ctx.car.id, driver: ctx.car.driver.name, code: carCode(ctx.car.driver.name), rivalId, severity, severityName: SEV_NAME[severity], lapRaised: ctx.lap, ...extra };
  }

  tyreText(ctx) {
    const { car, life } = ctx;
    return `${Math.round(ctx.ourRead?.stintLaps ?? car.tyreAge)}-lap ${car.tireCompound}s (${Math.round((car.tyreAge / life) * 100)}% of their life)`;
  }

  recNeutral(ctx, nr, opt, agrees, noise) {
    const { car, position } = ctx;
    const label = nr.kind === "SC" ? "Safety car" : "VSC";
    const pitNow = opt("pit_now");
    const stay = ctx.ev?.options?.filter((o) => o.id !== "pit_now").sort((a, b) => a.finish - b.finish)[0] || null;
    const box = pitNow && (!stay || pitNow.finish <= stay.finish) && nr.due;
    const margin = pitNow && stay ? Math.abs(pitNow.finish - stay.finish) : 0;
    const followers = nr.likely.length;
    const conf = confidenceFrom({ margin, noise: noise(6) + (followers ? 0.4 : 0), basis: BASIS.model, horizon: 2, agree: box ? agrees("pit_now") : null });
    return this.base(ctx, "neutral", null, box ? SEVERITY.critical : followers >= 2 ? SEVERITY.advice : SEVERITY.info, {
      title: box ? `${label}: box now for ${pitNow.compound}s` : `${label}: stay out`,
      situation: `${label} deployed. ${lastName(car.driver.name)} P${position} on ${this.tyreText(ctx)}${nr.owes ? ", second compound still owed" : ""}.`,
      threat: `A stop costs ~${nr.saving.toFixed(1)}s less than under green. ${followers ? `${followers} of the ${nr.nearCount} cars around you are due a stop and likely to box (${nr.likely.slice(0, 3).map((x) => lastName(x.name)).join(", ")}).` : "None of the cars around you is due a stop."}`,
      action: box ? `Box this lap for ${pitNow.compound}s.` : `Stay out and keep track position${stay?.k != null ? `; plan to stop around lap ${ctx.lap + stay.k}` : ""}.`,
      why: pitNow && stay
        ? `Projected P${pitNow.position} if you box now vs P${stay.position} on the best alternative (${stay.label.toLowerCase()}), ${Math.abs(pitNow.finish - stay.finish).toFixed(1)}s apart over the race.`
        : `Your tyres are only ${nr.tyreAgePct}% used: a stop now buys little.`,
      risk: box
        ? `If the cars around you stay out you rejoin behind them${pitNow.rejoin?.behind ? ` (around P${pitNow.rejoin.position}, behind ${lastName(pitNow.rejoin.behind)})` : ""} and must pass on track: here that needs ~${(0.3 + (this.engine.overtakingDifficulty ?? 0.5)).toFixed(1)}s a lap of pace for a 50/50 move.`
        : `${followers ? `${followers} rivals get a cheap stop and fresher tyres; expect pressure late in the stint.` : "If the safety car stays out longer than expected, the window may close."}`,
      confidence: conf,
      basis: BASIS.model,
      command: box ? { type: "PIT", value: pitNow.compound } : null,
      actionLabel: box ? "Box now" : null,
      facts: [fact("Pit saving", `${nr.saving.toFixed(1)}s`, BASIS.model), fact("Likely to stop nearby", `${followers}/${nr.nearCount}`, BASIS.estimate), pitNow && fact("Box now", `P${pitNow.position}`, BASIS.model), stay && fact(stay.label, `P${stay.position}`, BASIS.model)].filter(Boolean),
    });
  }

  recCover(ctx, cv, opt, agrees, noise) {
    const { car } = ctx;
    const pitNow = opt("pit_now");
    const lost = cv.lostAlready;
    const best = ctx.ev?.best;
    const respond = !lost || best?.id === "pit_now";
    const conf = confidenceFrom({ margin: Math.abs(cv.deficit), noise: noise(2), basis: BASIS.model, horizon: 2, agree: respond ? agrees("pit_now") : null });
    return this.base(ctx, "cover", cv.rivalId, lost ? SEVERITY.warning : SEVERITY.critical, {
      rival: cv.rival,
      title: lost ? `${lastName(cv.rival)}'s undercut is through` : `${cv.team} have boxed ${lastName(cv.rival)}: cover now`,
      situation: `${lastName(cv.rival)} was ${cv.gapBefore.toFixed(1)}s behind ${lastName(car.driver.name)} and has pitted. You're on ${this.tyreText(ctx)}.`,
      threat: `On fresh ${cv.compound}s they gain ~${Math.max(0, cv.gain).toFixed(1)}s by the time you've responded a lap later.`,
      action: respond ? `Box this lap for ${pitNow?.compound || cv.compound}s.` : `Don't chase it: ${best ? best.label.toLowerCase() : "extend"} and run an offset strategy.`,
      why: lost
        ? `Even responding now leaves you ~${cv.deficit.toFixed(1)}s behind after the stops.${best ? ` Best option by the numbers: ${best.label.toLowerCase()} (projected P${best.position}).` : ""}`
        : `Responding now keeps you ~${Math.abs(cv.deficit).toFixed(1)}s ahead after both stops${pitNow ? ` (projected P${pitNow.position})` : ""}.`,
      risk: pitNow ? `${stintText(pitNow)}Rejoin around P${pitNow.rejoin?.position}${pitNow.rejoin?.behind ? ` behind ${lastName(pitNow.rejoin.behind)}` : ""}.` : "Late in the race: a stop may not pay back.",
      confidence: conf,
      basis: BASIS.model,
      command: respond && pitNow ? { type: "PIT", value: pitNow.compound } : null,
      actionLabel: respond ? "Cover" : null,
      facts: [fact("Gap before their stop", `${cv.gapBefore.toFixed(1)}s`), fact("Their undercut gain", `${cv.gain.toFixed(1)}s`, BASIS.model), fact("After both stops", cv.deficit > 0 ? `${cv.deficit.toFixed(1)}s behind` : `${Math.abs(cv.deficit).toFixed(1)}s ahead`, BASIS.model)],
    });
  }

  recUndercutThreat(ctx, t, opt, agrees, noise) {
    const { car, position } = ctx;
    const pitNow = opt("pit_now");
    const pit2 = opt("pit_2");
    const ext = opt("extend_5") || opt("no_stop");
    const cover = [pitNow, pit2].filter(Boolean).sort((a, b) => a.finish - b.finish)[0] || null;
    const coverKeeps = cover?.vsRival != null ? cover.vsRival > 0 : null;
    const stayKeeps = ext?.vsRival != null ? ext.vsRival > 0 : null;
    const pc = paceCall(this.engine, car, { lapsToStop: 3, threatBehind: true });
    const canPush = pc?.mode === "Push";
    const critical = t.intent >= 0.68 && (t.windowOpen || (t.lapsToWindow ?? 9) <= 1);
    // Recommend covering unless covering costs more than it protects
    const doCover = cover && (coverKeeps !== false) && (stayKeeps === false || (cover.timeVsBest ?? 0) < 3.5);
    const margin = Math.max(0.2, t.margin) + t.intent;
    const conf = confidenceFrom({ margin, noise: noise(3), basis: BASIS.estimate, horizon: 3, agree: doCover ? agrees(cover.id) : null });
    const rl = lastName(t.rival);
    return this.base(ctx, "undercut-threat", t.rivalId, critical ? SEVERITY.critical : SEVERITY.warning, {
      rival: t.rival,
      title: `${t.team} preparing an undercut with ${rl}`,
      situation: `${lastName(car.driver.name)} P${position} on ${this.tyreText(ctx)}. ${rl} is ${t.gap.toFixed(1)}s behind.`,
      threat: `${t.team} is showing signs of preparing an undercut: ${t.signals.join("; ")}.`,
      action: doCover
        ? `Consider pitting within the next ${cover.k === 0 ? "1–2 laps" : "2 laps"} for ${cover.compound}s to protect track position.`
        : canPush
          ? `Stay out and push for ${lapsText(pc.laps)} to build the gap past their undercut gain.`
          : `Stay out: covering costs more than the place is worth here.`,
      why: doCover
        ? `If they box first and you respond a lap later they gain ~${Math.max(0, t.gain).toFixed(1)}s, more than the ${t.gap.toFixed(1)}s gap. Covering now projects P${cover.position}${cover.vsRival != null ? `, ${Math.abs(cover.vsRival).toFixed(1)}s ${cover.vsRival > 0 ? "ahead of" : "behind"} ${rl}` : ""} at the flag.`
        : canPush
          ? `Push is worth ~${pc.gain.toFixed(1)}s over ${lapsText(pc.laps)}; they need ~${Math.max(0, t.gain - t.gap).toFixed(1)}s more than the gap to get through.`
          : `Extending projects P${ext?.position ?? "–"} against P${cover?.position ?? "–"} for an early stop.`,
      risk: doCover
        ? `${stintText(cover)}Rejoin around P${cover.rejoin?.position}${cover.rejoin?.behind ? ` behind ${lastName(cover.rejoin.behind)}` : ""}${cover.traffic?.loss > 0.3 ? `, ~${cover.traffic.loss.toFixed(1)}s lost in traffic` : ""}. ${cover.timeVsBest > 0.2 ? `If ${rl} doesn't stop, you've given away ~${cover.timeVsBest.toFixed(1)}s.` : "Covering costs no measurable race time if they don't stop."}`
        : `If they do undercut, you lose the place to ${rl} and need ~${(0.3 + (this.engine.overtakingDifficulty ?? 0.5)).toFixed(1)}s a lap to pass back on track.`,
      confidence: conf,
      basis: BASIS.estimate,
      command: doCover ? { type: "PIT", value: cover.compound } : canPush ? { type: "MODE", value: "Push" } : null,
      actionLabel: doCover ? "Box this lap" : canPush ? "Push" : null,
      intent: t.intent,
      facts: [
        fact("Gap", `${t.gap.toFixed(1)}s`),
        fact("Their undercut gain", `${t.gain.toFixed(1)}s`, BASIS.model),
        fact("Intent", `${Math.round(t.intent * 100)}%`, BASIS.estimate),
        t.trend != null && fact("Gap trend", `${t.trend > 0 ? "+" : ""}${t.trend.toFixed(2)}s/lap`),
        t.lapsToWindow != null && fact("Their window", t.windowOpen ? "Open" : `in ${lapsText(t.lapsToWindow)}`, BASIS.estimate),
      ].filter(Boolean),
    });
  }

  recUndercutChance(ctx, ch, opt, agrees, noise) {
    const { car } = ctx;
    const pitNow = opt("pit_now");
    const keeps = pitNow?.vsRival != null ? pitNow.vsRival > 0 : null;
    const worth = pitNow && (keeps !== false) && (pitNow.timeVsBest ?? 0) < 4 && !ch.extraStop;
    const conf = confidenceFrom({ margin: ch.margin, noise: noise(2), basis: BASIS.model, horizon: 2, agree: worth ? agrees("pit_now") : null });
    const rl = lastName(ch.rival);
    return this.base(ctx, "undercut-chance", ch.rivalId, !worth ? SEVERITY.info : ch.margin > 0.8 ? SEVERITY.warning : SEVERITY.advice, {
      rival: ch.rival,
      alert: worth,
      title: worth ? `Undercut on ${rl} is on` : `Undercut on ${rl}: marginal`,
      situation: `${lastName(car.driver.name)} is ${ch.gap.toFixed(1)}s behind ${rl} on ${this.tyreText(ctx)}.`,
      threat: `Fresh ${ch.compound}s gain ~${ch.gain.toFixed(1)}s over the stop cycle, ${ch.margin.toFixed(1)}s more than the gap.`,
      action: worth ? `Box this lap for ${ch.compound}s to undercut ${rl}.` : `Hold for now: the undercut works on paper but ${ch.extraStop ? "it would force an extra stop" : "the race-time cost is too high"}.`,
      why: pitNow ? `Projected P${pitNow.position}${pitNow.vsRival != null ? `, ${Math.abs(pitNow.vsRival).toFixed(1)}s ${pitNow.vsRival > 0 ? "ahead of" : "behind"} ${rl}` : ""}; ${pitNow.timeVsBest > 0 ? `${pitNow.timeVsBest.toFixed(1)}s slower overall than the best timing` : "also the quickest timing overall"}.` : "",
      risk: `${rl} can cover by boxing this lap${ch.theirWindow?.nowOpen ? " (their window is open)" : ""}. ${ch.extraStop ? "The new set can't reach the flag: this commits you to another stop. " : ""}Rejoin around P${pitNow?.rejoin?.position ?? "–"}${pitNow?.rejoin?.behind ? ` behind ${lastName(pitNow.rejoin.behind)}` : ""}.`,
      confidence: conf,
      basis: BASIS.model,
      command: worth ? { type: "PIT", value: ch.compound } : null,
      actionLabel: worth ? "Undercut" : null,
      facts: [fact("Gap ahead", `${ch.gap.toFixed(1)}s`), fact("Undercut gain", `${ch.gain.toFixed(1)}s`, BASIS.model), fact("Our tyre used", `${ch.ourWearPct}%`, BASIS.model)],
    });
  }

  recOvercut(ctx, oc, noise) {
    const rl = lastName(oc.rival);
    const conf = confidenceFrom({ margin: Math.abs(oc.best.final), noise: noise(oc.best.k + 1), basis: BASIS.model, horizon: oc.best.k + 1 });
    const boxLap = ctx.lap + oc.best.k - 1;
    return this.base(ctx, oc.works ? "overcut" : "overcut-off", oc.rivalId, oc.works ? SEVERITY.warning : SEVERITY.info, {
      rival: oc.rival,
      alert: oc.works,
      title: oc.works ? `Overcut on ${rl}: stay out ${lapsText(oc.best.k)}` : `${rl} has pitted: overcut won't work`,
      situation: `${rl} was ${oc.before.toFixed(1)}s ahead and has pitted for ${oc.theirCompound}s.`,
      threat: oc.traffic ? `They rejoin behind ${lastName(oc.traffic.behind)}, costing them ~${oc.traffic.perLap.toFixed(2)}s a lap until they pass.` : "They rejoin in clear air.",
      action: oc.works ? `Stay out and push; box at the end of lap ${boxLap} for ${oc.ourNext}s.` : `Respond in the next lap or two; staying out longer loses more.`,
      why: `Best case after your stop: ${oc.best.final < 0 ? `${Math.abs(oc.best.final).toFixed(1)}s ahead` : `${oc.best.final.toFixed(1)}s behind`} of ${rl} (stay out ${lapsText(oc.best.k)}).`,
      risk: oc.works ? "Your old tyres lose pace every lap; a slow lap or traffic wipes out the margin." : "Responding now still leaves you behind unless they hit traffic.",
      confidence: conf,
      basis: BASIS.model,
      command: oc.works ? { type: "MODE", value: "Push" } : null,
      actionLabel: oc.works ? "Push" : null,
      facts: [fact("Gap before their stop", `${oc.before.toFixed(1)}s`), fact("Best stay-out", lapsText(oc.best.k), BASIS.model), fact("Result", oc.best.final < 0 ? `${Math.abs(oc.best.final).toFixed(1)}s ahead` : `${oc.best.final.toFixed(1)}s behind`, BASIS.model)],
    });
  }

  recOvercutThreat(ctx, ot, noise) {
    const rl = lastName(ot.rival);
    const conf = confidenceFrom({ margin: Math.abs(ot.margin), noise: noise(ot.stopIn + 1), basis: BASIS.estimate, horizon: ot.stopIn + 1 });
    const pushes = ot.pushFixes;
    return this.base(ctx, "overcut-threat", ot.rivalId, ot.margin < 0 ? SEVERITY.warning : SEVERITY.advice, {
      rival: ot.rival,
      title: `${rl} is staying out to overcut`,
      situation: `You've pitted; ${rl} (${ot.team}) is still out on old tyres.`,
      threat: ot.margin < 0 ? `On current pace they'd come out ~${Math.abs(ot.margin).toFixed(1)}s ahead after stopping in ~${lapsText(ot.stopIn)}.` : `They'd come out ~${ot.margin.toFixed(1)}s behind you: close.`,
      action: pushes || ot.margin >= 0 ? `Push for ${lapsText(ot.stopIn + 1)} on the new set.` : "Push, but expect to lose the place: their tyres are holding up.",
      why: `Push mode is worth ~${ot.pushGain.toFixed(1)}s over that spell${ot.needPerLap ? `; you need ~${ot.needPerLap.toFixed(2)}s a lap` : ""}.`,
      risk: `Push wears the tyres ×${DRIVE_MODES.Push.wear}; fine early in a stint, costly if the stint is long.`,
      confidence: conf,
      basis: BASIS.estimate,
      command: ctx.car.driverMode !== "Push" ? { type: "MODE", value: "Push" } : null,
      actionLabel: ctx.car.driverMode !== "Push" ? "Push" : null,
      facts: [fact("Margin after their stop", `${ot.margin > 0 ? "+" : ""}${ot.margin.toFixed(1)}s`, BASIS.estimate), fact("Their stop in", lapsText(ot.stopIn), BASIS.estimate)],
    });
  }

  recTrackPosition(ctx, tp, opt) {
    const rl = lastName(tp.rival);
    const pitNow = opt("pit_now");
    const stay = opt("no_stop");
    const hold = tp.pHold >= 0.35;
    const conf = confidenceFrom({ margin: Math.abs(tp.pHold - 0.5) * 3, noise: 0.8, basis: BASIS.model, horizon: tp.catchLap - ctx.lap });
    return this.base(ctx, "track-position", tp.rivalId, tp.pHold < 0.35 ? SEVERITY.warning : SEVERITY.advice, {
      rival: tp.rival,
      title: hold ? `Hold track position against ${rl}` : `${rl} will catch you on fresher tyres`,
      situation: `${rl} is ${tp.gap.toFixed(1)}s behind on tyres ${tp.ageGap} laps younger; both cars run to the flag.`,
      threat: `They catch you around lap ${tp.catchLap} with ~${tp.edge.toFixed(2)}s a lap in hand. Passing here needs ~${tp.threshold.toFixed(1)}s a lap for a 50/50 move.`,
      action: hold ? `Prioritise track position: defend when they arrive.` : pitNow && stay && pitNow.finish < stay.finish ? `Prioritise tyres: box for ${pitNow.compound}s.` : `Defend and limit the loss; a stop doesn't pay back.`,
      why: `Chance of keeping the place to the flag: ~${Math.round(tp.pHold * 100)}% (per-lap pass odds ${Math.round(tp.pPassPerLap * 100)}% over ${lapsText(tp.remaining)}).`,
      risk: hold ? `Defend mode costs ~${DRIVE_MODES.Defend.delta.toFixed(2)}s a lap and wears tyres ×${DRIVE_MODES.Defend.wear}.` : "A late stop gives up track position to the cars around you too.",
      confidence: conf,
      basis: BASIS.model,
      command: hold ? { type: "MODE", value: "Defend" } : null,
      actionLabel: hold ? "Defend" : null,
      facts: [fact("Catch lap", `L${tp.catchLap}`, BASIS.model), fact("Hold to flag", `${Math.round(tp.pHold * 100)}%`, BASIS.model), fact("Tyre age gap", lapsText(tp.ageGap))],
    });
  }

  recPlan(ctx, ev, brief, agrees, noise) {
    const { car } = ctx;
    const best = ev.best;
    const second = ev.options.find((o) => o.id !== best.id) || null;
    const soon = best.k != null && best.k <= 2;
    const conf = confidenceFrom({ margin: ev.margin ?? 0, noise: noise((best.k ?? ev.lapsLeft) + 2), basis: BASIS.model, horizon: (best.k ?? 5) + 1, agree: agrees(best.id) });
    const planner = brief?.pitPlan;
    const lockedNote = planner?.locked ? " The locked plan is still followed unless you change it." : "";
    const ext = ev.options.find((o) => o.id === "extend_5");
    const title = best.k === null ? "Run to the flag" : best.k === 0 ? `Pit now for ${best.compound}s` : best.id === "extend_5" ? `Extend: box around lap ${ctx.lap + best.k}` : `Box in ${lapsText(best.k)} for ${best.compound}s`;
    return this.base(ctx, "plan", null, soon && (ev.margin ?? 0) > 1 ? SEVERITY.advice : SEVERITY.info, {
      alert: best.k === 0 && (ev.margin ?? 0) > 1.5,
      title,
      situation: `${lastName(car.driver.name)} P${ctx.position} on ${this.tyreText(ctx)}, ${lapsText(ev.lapsLeft)} to go.`,
      threat: ev.owes ? "Second dry compound still owed." : best.k === null ? "Tyres can reach the flag." : "Stop still to make.",
      action: best.k === null ? "Stay out to the flag and manage the tyres." : `${best.label} (${best.compound}s).${lockedNote}`,
      why: second ? `${best.label} projects P${best.position}, ${Math.abs(second.finish - best.finish).toFixed(1)}s quicker than ${second.label.toLowerCase()} (P${second.position}).` : `Only option left.`,
      risk: best.k === null ? `Tyres at ${Math.round(((car.tyreAge + ev.lapsLeft) / ctx.life) * 100)}% of their life at the flag.` : `Rejoin around P${best.rejoin?.position}${best.rejoin?.behind ? ` behind ${lastName(best.rejoin.behind)}` : ""}${best.exposure?.length ? `; ${best.exposure.join(", ")} could undercut while you wait` : ""}.${ext && best.id !== "extend_5" ? ` Extending 5 laps costs ${ext.timeVsBest.toFixed(1)}s.` : ""}`,
      confidence: conf,
      basis: BASIS.model,
      command: best.k === 0 ? { type: "PIT", value: best.compound } : null,
      actionLabel: best.k === 0 ? "Box now" : null,
      facts: ev.options.slice(0, 4).map((o) => fact(o.label, `P${o.position} · ${o.timeVsBest === 0 ? "best" : `+${o.timeVsBest.toFixed(1)}s`}`, BASIS.model)),
    });
  }

  recPace(ctx, pc, noise) {
    const { car } = ctx;
    const push = pc.mode === "Push";
    const conf = confidenceFrom({ margin: push ? pc.gain : pc.avoids, noise: noise(pc.laps), basis: BASIS.model, horizon: pc.laps });
    const serious = !push && pc.budget < -2.5 && pc.avoids > 1.5;
    return this.base(ctx, push ? "push" : "conserve", null, serious ? SEVERITY.warning : SEVERITY.advice, {
      alert: serious,
      title: push ? `Push for ${lapsText(pc.laps)}` : `Conserve tyres for ${lapsText(pc.laps)}`,
      situation: `${lastName(car.driver.name)} on ${this.tyreText(ctx)}; ${pc.budget >= 0 ? `${pc.budget.toFixed(1)} laps of tyre life in hand` : `${Math.abs(pc.budget).toFixed(1)} laps short of life`} at the planned stop.`,
      threat: push ? (pc.reason === "defend" ? "Pressure from behind." : `${pc.target} is within reach ahead.`) : "The tyres won't reach the planned stop before the cliff.",
      action: push ? `Push mode for ${lapsText(pc.laps)}, then back to balanced.` : `Conserve for ${lapsText(pc.laps)}.`,
      why: push ? `Worth ~${pc.gain.toFixed(1)}s for ${pc.wearCost.toFixed(1)} laps of tyre life, which you have spare.` : `Costs ~${pc.cost.toFixed(1)}s but avoids up to ~${pc.avoids.toFixed(1)}s a lap on the cliff.`,
      risk: push ? `More mistakes (×1.4) and engine heat while pushing.` : `Cars behind close in while you save.`,
      confidence: conf,
      basis: BASIS.model,
      command: car.driverMode !== pc.mode ? { type: "MODE", value: pc.mode } : null,
      actionLabel: car.driverMode !== pc.mode ? pc.mode : null,
      facts: [fact("Tyre budget", `${pc.budget > 0 ? "+" : ""}${pc.budget.toFixed(1)} laps`, BASIS.model), push ? fact("Gain", `${pc.gain.toFixed(1)}s`, BASIS.model) : fact("Cost", `${pc.cost.toFixed(1)}s`, BASIS.model)],
    });
  }

  // ─── Optional automation ───────────────────────────────────────────────────

  automate(cars) {
    const { cover, safetyCar } = this.automation;
    if (!cover && !safetyCar) return;
    cars.forEach((c) => {
      (c.recs || []).forEach((r) => {
        if (!r.command || r.command.type !== "PIT" || r.severity < SEVERITY.critical) return;
        const allowed = (cover && ["cover", "undercut-threat"].includes(r.type)) || (safetyCar && r.type === "neutral");
        if (!allowed) return;
        const tag = `${r.key}@${this.lap()}`;
        if (this.applied.has(tag)) return;
        const car = this.engine.cars.find((x) => x.id === r.carId);
        if (!car || car.pitStopStatus !== "None") return;
        this.applied.add(tag);
        this.apply(r);
        const a = this.alerts.get(r.key);
        if (a) this.alerts.set(r.key, { ...a, applied: true });
        this.engine.addComm("Engineer", `${lastName(car.driver.name)}, box this lap: ${r.title.toLowerCase()}. (Strategy desk automation)`, true);
      });
    });
  }

  /** Carry out a recommendation's command (only when the player clicks, or automation is on). */
  apply(rec) {
    if (!rec?.command) return;
    if (this.engineer?.apply) this.engineer.apply(rec.carId, { command: rec.command });
    else this.engine.playerCommand(rec.carId, rec.command.type, rec.command.value);
    const a = this.alerts.get(rec.key);
    if (a) this.alerts.set(rec.key, { ...a, applied: true });
    this.key = null;
    this.publish();
  }
}

/** What stopping on this option commits us to for the rest of the race. */
function stintText(o) {
  if (!o || o.k == null) return "";
  return o.stops > 1 ? `Stopping now commits you to another stop later (${lapsText(o.endAge)} is too far for one set). ` : `The next set has to last ${lapsText(o.endAge)}. `;
}

/** Tyre-age correction for observed pace: generic compound offset + linear wear (no per-car skill). */
function tyreCorrection(car, o) {
  const spec = COMPOUNDS[o.compound];
  if (!spec || car.profile.isWet) return 0;
  return spec.offset + spec.deg * (car.profile.trackWear || 1.2) * (o.tyreAge || 0);
}

export { pitLossOf, round1 };
