// Reliable game-day timer: GitHub's own cron runs the score check only a few
// times a day, so this Cloudflare Worker cron fires every five minutes and
// dispatches the check only while a game is in progress without a final score.
// Once the feed shows "Final:" for the game, it stops dispatching.

const REPO = "davidpacold/boise-state-football-calendar";
const FEED_PATH = "docs/boise-state-football.ics";
const WORKFLOW = "game-day-results.yml";
const ZONE = "America/Denver";
const HOUR = 3600 * 1000;

function zoneOffsetMs(utcMs) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
    +parts.hour, +parts.minute, +parts.second);
  return asUtc - utcMs;
}

// Convert Mountain Time wall-clock fields to a UTC timestamp (DST-aware).
export function denverToUtc(y, mo, d, h = 0, mi = 0, s = 0) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let utc = wall - zoneOffsetMs(wall);
  utc = wall - zoneOffsetMs(utc);
  return utc;
}

// Mirrors game_day_check.needs_update(): true while a game has kicked off,
// lacks a final result, and is inside its result window.
export function awaitingFinal(text, nowMs) {
  const unfolded = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  for (const block of unfolded.split("BEGIN:VEVENT\n").slice(1)) {
    const lines = block.split("END:VEVENT")[0].split("\n");
    if (lines.some((l) => l.startsWith("DESCRIPTION:") && l.includes("Final: "))) continue;
    const start = lines.find((l) => l.startsWith("DTSTART"));
    if (!start) continue;
    const value = start.split(":").slice(1).join(":");
    let kickoff;
    let windowMs;
    if (start.includes(";VALUE=DATE:")) {
      const m = value.match(/^(\d{4})(\d{2})(\d{2})$/);
      if (!m) continue;
      kickoff = denverToUtc(+m[1], +m[2], +m[3]);
      windowMs = 36 * HOUR; // TBA game may finish late; include next morning
    } else {
      const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
      if (!m) continue;
      kickoff = denverToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
      windowMs = 12 * HOUR;
    }
    if (kickoff <= nowMs && nowMs <= kickoff + windowMs) return true;
  }
  return false;
}

async function github(env, path, init = {}) {
  const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "game-day-timer",
      "X-GitHub-Api-Version": "2022-11-28",
      Accept: "application/vnd.github+json",
      ...(init.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub ${init.method || "GET"} ${path}: ${response.status} ${await response.text()}`);
  }
  return response;
}

// Only the calendar workflows matter; an unrelated run must not block score checks.
// Any status other than "completed" (queued, in_progress, waiting, pending,
// requested) means a check is already on its way.
const ACTIVE_WORKFLOWS = [WORKFLOW, "update-calendar.yml"];

async function runInFlight(env) {
  for (const workflow of ACTIVE_WORKFLOWS) {
    const response = await github(env, `/actions/workflows/${workflow}/runs?per_page=10`);
    const { workflow_runs: runs = [] } = await response.json();
    if (runs.some((run) => run.status !== "completed")) return true;
  }
  return false;
}

export async function tick(env, nowMs = Date.now()) {
  // Read through the API (not Pages) so a just-published final isn't hidden by CDN caching.
  const feed = await (await github(env, `/contents/${FEED_PATH}?ref=main`, {
    headers: { Accept: "application/vnd.github.raw" },
  })).text();
  if (!awaitingFinal(feed, nowMs)) return "idle: no game awaiting a final";
  if (await runInFlight(env)) return "skip: a workflow run is already in progress";
  await github(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main" }),
  });
  return "dispatched score check";
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(tick(env).then(
      (msg) => console.log(msg),
      (error) => console.error(`tick failed: ${error.message}`),
    ));
  },
};
