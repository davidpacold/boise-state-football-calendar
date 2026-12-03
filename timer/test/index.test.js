import { test } from "node:test";
import assert from "node:assert/strict";
import { awaitingFinal, denverToUtc, tick } from "../src/index.js";

const event = (dtstart, description) =>
  `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\n${dtstart}\r\nDESCRIPTION:${description}\r\n` +
  `BEGIN:VALARM\r\nDESCRIPTION:Boise State kickoff in 30 minutes\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const at = (iso) => Date.parse(iso);

test("Denver conversion handles MST and MDT", () => {
  assert.equal(denverToUtc(2026, 12, 4, 18, 0), at("2026-12-05T01:00:00Z"));
  assert.equal(denverToUtc(2026, 9, 5, 13, 30), at("2026-09-05T19:30:00Z"));
});

test("active from kickoff through 12 hours until final", () => {
  const live = event("DTSTART;TZID=America/Denver:20261204T180000", "Season: 2026");
  assert.equal(awaitingFinal(live, at("2026-12-05T00:59:00Z")), false);
  assert.equal(awaitingFinal(live, at("2026-12-05T01:00:00Z")), true);
  assert.equal(awaitingFinal(live, at("2026-12-05T12:59:00Z")), true);
  assert.equal(awaitingFinal(live, at("2026-12-05T13:01:00Z")), false);
  const final = event("DTSTART;TZID=America/Denver:20261204T180000", "Final: W 35-17 | Season: 2026");
  assert.equal(awaitingFinal(final, at("2026-12-05T02:00:00Z")), false);
});

test("folded Final line still counts as final", () => {
  const text = "BEGIN:VEVENT\r\nDTSTART;TZID=America/Denver:20261204T180000\r\n" +
    "DESCRIPTION:Big 12 Championship | Fin\r\n al: W 35-17\r\nEND:VEVENT\r\n";
  assert.equal(awaitingFinal(text, at("2026-12-05T02:00:00Z")), false);
});

test("TBA game covers game day and following morning", () => {
  const tba = event("DTSTART;VALUE=DATE:20261205", "Kickoff time TBA");
  assert.equal(awaitingFinal(tba, at("2026-12-05T06:59:00Z")), false);
  assert.equal(awaitingFinal(tba, at("2026-12-05T07:00:00Z")), true);
  assert.equal(awaitingFinal(tba, at("2026-12-06T18:59:00Z")), true);
  assert.equal(awaitingFinal(tba, at("2026-12-06T19:01:00Z")), false);
});

function fakeGithub(feed, activeRuns = 0) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push(`${init.method || "GET"} ${new URL(url).pathname}`);
    if (url.includes("/contents/")) return new Response(feed);
    if (url.includes("/actions/runs")) return Response.json({ total_count: activeRuns });
    return new Response(null, { status: 204 });
  };
  return calls;
}

test("dispatches only during a game without a final", async () => {
  const live = event("DTSTART;TZID=America/Denver:20261204T180000", "Season: 2026");
  let calls = fakeGithub(live);
  assert.equal(await tick({ GITHUB_TOKEN: "t" }, at("2026-12-05T02:00:00Z")), "dispatched score check");
  assert.ok(calls.at(-1).startsWith("POST") && calls.at(-1).endsWith("/game-day-results.yml/dispatches"));

  calls = fakeGithub(live, 1);
  assert.match(await tick({ GITHUB_TOKEN: "t" }, at("2026-12-05T02:00:00Z")), /^skip/);
  assert.ok(!calls.some((c) => c.startsWith("POST")));

  const final = event("DTSTART;TZID=America/Denver:20261204T180000", "Final: W 35-17");
  calls = fakeGithub(final);
  assert.match(await tick({ GITHUB_TOKEN: "t" }, at("2026-12-05T02:00:00Z")), /^idle/);
  assert.equal(calls.length, 1);
});
