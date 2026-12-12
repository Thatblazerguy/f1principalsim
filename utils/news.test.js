import test from "node:test";
import assert from "node:assert/strict";
import { createAiTeams } from "../data/teams.js";
import {
  boardTarget, buildNewTeamArticle, buildTakeoverArticle, expectationFor, findNews, publishNews, takeoverBudget,
} from "../game/news.js";

const rng = () => 0;

test("takeover budget and expectations scale with car strength", () => {
  const grid = createAiTeams();
  const merc = grid.find((t) => t.name === "Mercedes");
  const cadillac = grid.find((t) => t.name === "Cadillac");
  assert.ok(takeoverBudget(merc) > takeoverBudget(cadillac));
  assert.equal(expectationFor(merc).id, "title");
  assert.equal(expectationFor(cadillac).id, "rebuild");
  assert.equal(boardTarget(merc, grid).rank, 1);
  assert.equal(boardTarget(cadillac, grid).rank, grid.length);
});

test("takeover article names the principal, team and retained drivers", () => {
  const grid = createAiTeams();
  const ferrari = grid.find((t) => t.name === "Ferrari");
  const a = buildTakeoverArticle({ team: ferrari, principal: "Sam Carter", allTeams: grid, rng });
  assert.equal(a.kind, "takeover");
  assert.match(a.headline, /Sam Carter|Ferrari/);
  assert.equal(a.dateline, "Maranello");
  assert.equal(a.season, 2026);
  const text = a.body.join(" ");
  assert.match(text, /Lewis Hamilton and Charles Leclerc/);
  assert.ok(a.facts.some((f) => f.label === "Board target"));
});

test("new team article and publishing to the feed", () => {
  const grid = createAiTeams();
  const team = { name: "Apex Racing", budget: 120, powerUnit: "Honda", specs: { ovr: 86 }, drivers: grid[0].drivers, color: "#2F6FEB" };
  const a = buildNewTeamArticle({ team, principal: "", gridSize: 12, rng });
  assert.equal(a.kind, "new-team");
  assert.match(a.body[0], /12 teams/);
  assert.match(a.body[0], /a new Team Principal/);

  const state = { season: { currentDay: 5 }, notifications: [] };
  publishNews(state, a);
  assert.equal(state.news.length, 1);
  assert.equal(state.notifications[0].articleId, a.id);
  assert.equal(findNews(state, a.id), a);
});
