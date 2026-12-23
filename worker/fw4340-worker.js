// Cloudflare Worker for the Llandudno tide page (https://geoffcowen.github.io/weather/).
//
// It does these jobs:
//  1. Davis relay: the latest reading of the Llandudno RNLI Davis station, plus a shared history of readings (last
//     24 hours) so every visitor sees the same graph. The readings come from WeatherLink (see 4), collected on a timer
//     whether or not anyone has the page open. If WeatherLink fails or stops updating, a visitor's request falls back
//     to the same station (CWOP FW4340) on the aprs.fi API.
//  2. Timers: starts the GitHub "Refresh tides" and "Refresh wind" jobs on time, because GitHub's own
//     schedule has not been starting them.
//  3. Timers for the Shoot Weather page (geoffcowen/shoot_weather): see the Shoot Weather section below.
//  4. Boathouse wind from Davis's official WeatherLink v2 API, at /boathouse, with a check of the two codes at
//     /boathouse-test: see the Boathouse section below.
//
// Settings in Cloudflare (Worker -> Settings):
//  - Secret APRS_KEY: the aprs.fi API key.
//  - Secret GH_TOKEN: a fine-grained GitHub token for geoffcowen/weather only, permission Actions: read and write.
//  - KV namespace binding DAVIS_KV: a KV store that holds the shared Davis history.
//  - Cron Triggers: "7 3 * * *" (tides), "20 */3 * * *" (wind) and "*/5 * * * *" (boathouse wind history).
//  - Secret SHOOT_GH_TOKEN and Cron Trigger "0,10,25 6,7,11,12,17,18 * * *" for Shoot Weather.
//  - Secret SHOOT_TEST_KEY: the password for the private "send a test alert" address (see shootTest below).
//  - Secrets WEATHERLINK_API_KEY (the v2 key, also called the v2 token) and WEATHERLINK_API_SECRET, from the station
//    owner's WeatherLink account. Optional WEATHERLINK_STATION_ID, only needed if the station cannot be found by name.
// None of the keys are in this repository or the web page. Each part simply switches off if its setting is missing.
//
// Kept within the aprs.fi API terms (https://aprs.fi/page/api):
//  - aprs.fi is only called when a visitor's page asks for the reading and WeatherLink has no recent one (no background
//    polling: the timer never calls it);
//  - each answer is reused for 5 minutes, so many visitors cause at most one aprs.fi call per 5 minutes;
//  - of its readings, the history keeps only those that visitor requests fetched;
//  - the page credits aprs.fi with a link.
const ALLOW = 'https://geoffcowen.github.io';
const UA = 'llandudno-tide-page/1.0 (+https://geoffcowen.github.io/weather/)';
const TTL = 300e3; // 5 minutes, for answers that involved aprs.fi
const TTL_WL = 120e3; // 2 minutes, for answers from WeatherLink alone
const DAVIS_CRON = '*/5 * * * *'; // must match the Cron Trigger in Cloudflare exactly
const WL_RECENT = 30 * 60; // a WeatherLink reading older than this (seconds) means the feed has stopped
const SAME = 300; // readings less than this far apart (seconds) are the same one: the two feeds stamp it a second apart
const KEEP = 24 * 3600; // history kept, seconds
const REPO = 'geoffcowen/weather';
const JOBS = { '7 3 * * *': 'refresh-tides.yml', '20 */3 * * *': 'refresh-wind.yml' };
let last = null; // {until, body} best-effort cache inside this Worker
let hist = null; // [[t, d, s, g], ...] oldest first, t in unix seconds

async function loadHist(env) {
  if (hist) return hist;
  hist = [];
  if (env.DAVIS_KV) {
    try { hist = (await env.DAVIS_KV.get('history', 'json')) || []; } catch (e) { hist = []; }
  }
  return hist;
}

async function addReading(env, r) {
  hist = null; // re-read the stored list first, in case another copy of this Worker added readings
  const h = await loadHist(env);
  if (h.length && r.t - h[h.length - 1][0] < SAME) return; // not a new reading
  h.push([r.t, r.d, r.s, r.g]);
  hist = h.filter(q => q[0] >= r.t - KEEP);
  if (env.DAVIS_KV) await env.DAVIS_KV.put('history', JSON.stringify(hist));
}

// The timer's job: save the newest WeatherLink reading. A new one appears every 15 minutes; asking every 5 means one
// failed call does not lose it. Only a new reading is written to the store.
async function collect(env) {
  const r = await boathouse(env);
  if (r.ok) await addReading(env, r);
}

// The reading for the page: WeatherLink, or aprs.fi if WeatherLink has nothing recent and aprs.fi has something newer.
async function latest(env) {
  const w = { ...(await boathouse(env)), src: 'weatherlink' };
  if (w.ok && Date.now() / 1000 - w.t < WL_RECENT) return { ttl: TTL_WL, body: w };
  const a = { ...(await latestAprs(env)), src: 'aprs' };
  return { ttl: TTL, body: a.ok && !(w.ok && w.t >= a.t) ? a : w.ok ? w : a };
}

async function latestAprs(env) {
  try {
    const u = 'https://api.aprs.fi/api/get?name=FW4340&what=wx&format=json&apikey=' + encodeURIComponent(env.APRS_KEY || '');
    const r = await fetch(u, { headers: { 'User-Agent': UA } });
    const j = await r.json();
    const e = j && j.result === 'ok' && j.entries && j.entries[0];
    const mph = v => (v == null || v === '' ? null : Math.round(parseFloat(v) * 2.236936)); // aprs.fi gives m/s
    return e
      ? { ok: true, t: parseInt(e.time, 10), d: e.wind_direction != null && e.wind_direction !== '' ? Math.round(parseFloat(e.wind_direction)) : null, s: mph(e.wind_speed), g: mph(e.wind_gust), c: e.temp != null ? parseFloat(e.temp) : null }
      : { ok: false, error: (j && j.description) || 'no data' };
  } catch (ex) {
    return { ok: false, error: 'aprs.fi could not be read' }; // the original error could contain the key
  }
}

async function startJob(env, file) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${file}/dispatches`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': UA, 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ ref: 'main' }),
  });
  const msg = `${file}: GitHub answered ${r.status}`;
  console.log(msg);
  if (r.status !== 204) throw new Error(msg + ' ' + (await r.text()));
}

// ---------------------------------------------------------------------------------------------
// Shoot Weather (geoffcowen/shoot_weather): starts its "Refresh forecast" job at 07:00, 12:00 and 18:00 UK time,
// checks it at +10 min (retries once) and again at +25 min. Copied from shoot_weather cloudflare/shoot-weather-cron.js.
// Needs secret SHOOT_GH_TOKEN (shoot_weather only, Actions read and write) and Cron Trigger "0,10,25 6,7,11,12,17,18 * * *".
// Alerts: failed runs email Geoff through GitHub; an ntfy phone alert is only sent if secret SHOOT_NTFY_TOPIC is set.
// The phone alert goes out if the update failed, or if the +25 min check itself could not be done (expired token, GitHub
// unreachable). Alerts raised before 08:00 UK time are handed to ntfy straight away with a delivery time of 08:00, so no
// 08:00 timer is needed.
const SHOOT_WEATHER_CRON = "0,10,25 6,7,11,12,17,18 * * *";

const SHOOT_REPO = "geoffcowen/shoot_weather";
const SHOOT_WORKFLOW = "forecast.yml";
const SHOOT_UK_HOURS = [7, 12, 18];
const SHOOT_QUIET_UNTIL = 8; // UK hour before which alerts are held
const SHOOT_PAGE = "https://geoffcowen.github.io/shoot_weather/";

async function shootWeatherScheduled(controller, env) {
  const now = new Date(controller.scheduledTime);
  const { hour, minute } = shootUkTime(now);
  if (!SHOOT_UK_HOURS.includes(hour)) return; // the other UTC hour of each pair, for when the clocks change
  const slotStart = new Date(now.getTime() - minute * 60000);
  slotStart.setUTCSeconds(0, 0);
  const label = String(hour).padStart(2, "0") + ":00";

  if (minute < 5) {
    await shootDispatch(env);
    console.log(`Shoot Weather ${label}: started forecast refresh`);
    return;
  }

  let state;
  try {
    state = await shootCheckSlot(env, slotStart);
  } catch (e) {
    console.log(`Shoot Weather ${label} check at +${minute} min could not be done: ${e}`);
    if (minute < 20) return; // may be a passing fault: the +25 min check decides
    const why = e.status === 401
      ? "GitHub rejected the access token, so it has probably expired. Make a new one and update SHOOT_GH_TOKEN in Cloudflare."
      : e.status ? `GitHub answered with error ${e.status}.` : `GitHub could not be reached (${e.message}).`;
    await shootAlert(env, `Shoot Weather ${label} check failed`,
      `Could not check whether the forecast refresh worked. ${why} The page may be showing an old forecast.`, shootHoldUntil(slotStart, hour));
    return;
  }
  console.log(`Shoot Weather ${label} check at +${minute} min: ${state}`);
  if (state === "ok") return;

  if (minute < 20) {
    if (state !== "running") await shootDispatch(env); // retry once
    return;
  }
  await shootAlert(env, `Shoot Weather ${label} update failed`,
    `The forecast refresh did not succeed (${state}), even after a retry. ` +
    `The page still shows the previous forecast. Check the Actions tab: https://github.com/${SHOOT_REPO}/actions`, shootHoldUntil(slotStart, hour));
}

// 08:00 UK time as a Date if this slot is earlier than that, otherwise null. The clocks change at 01:00 UTC, before
// the first slot, so counting whole hours from the slot is right on every day of the year.
function shootHoldUntil(slotStart, ukHour) {
  return ukHour < SHOOT_QUIET_UNTIL ? new Date(slotStart.getTime() + (SHOOT_QUIET_UNTIL - ukHour) * 3600e3) : null;
}

// "ok" | "running" | "failed" | "not started" | "no new forecast"
async function shootCheckSlot(env, slotStart) {
  const since = new Date(slotStart.getTime() - 60000).toISOString().replace(/\.\d+Z$/, "Z");
  const runs = (await shootGh(env, `/repos/${SHOOT_REPO}/actions/workflows/${SHOOT_WORKFLOW}/runs?per_page=20&created=${encodeURIComponent(">=" + since)}`)).workflow_runs || [];
  if (!runs.length) return "not started";
  if (runs.some(r => r.status === "completed" && r.conclusion === "success")) {
    const commits = await shootGh(env, `/repos/${SHOOT_REPO}/commits?path=forecast.json&per_page=1`);
    const last = commits[0] && new Date(commits[0].commit.committer.date);
    return last && last >= slotStart ? "ok" : "no new forecast";
  }
  if (runs.some(r => r.status !== "completed")) return "running";
  return "failed";
}

async function shootDispatch(env) {
  const res = await fetch(`https://api.github.com/repos/${SHOOT_REPO}/actions/workflows/${SHOOT_WORKFLOW}/dispatches`, {
    method: "POST", headers: shootGhHeaders(env), body: JSON.stringify({ ref: "main" }),
  });
  if (res.status !== 204) console.log(`Shoot Weather: dispatch refused, HTTP ${res.status}: ${await res.text()}`);
}

async function shootGh(env, path) {
  const res = await fetch("https://api.github.com" + path, { headers: shootGhHeaders(env), signal: AbortSignal.timeout(20e3) });
  if (!res.ok) throw Object.assign(new Error(`GitHub ${path}: HTTP ${res.status}`), { status: res.status });
  return res.json();
}

function shootGhHeaders(env) {
  return {
    Authorization: `Bearer ${env.SHOOT_GH_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "shoot-weather-cron",
    "Content-Type": "application/json",
  };
}

// Returns ntfy's HTTP status (200 = accepted), or null if no topic is set.
async function shootAlert(env, title, message, holdUntil) {
  if (!env.SHOOT_NTFY_TOPIC) { console.log("Shoot Weather: no SHOOT_NTFY_TOPIC set; alert not sent: " + message); return null; }
  const headers = { Title: title, Priority: "high", Tags: "warning", Click: SHOOT_PAGE };
  // ntfy keeps the message and delivers it at this time; it refuses delays under 10 seconds, so send at once if that close
  if (holdUntil && holdUntil.getTime() - Date.now() > 60e3) headers.At = String(Math.floor(holdUntil.getTime() / 1000));
  const res = await fetch(`https://ntfy.sh/${env.SHOOT_NTFY_TOPIC}`, { method: "POST", body: message, headers });
  console.log(`Shoot Weather: alert "${title}" ${headers.At ? "for 08:00 UK " : ""}sent to ntfy, HTTP ${res.status}`);
  return res.status;
}

// Private test address: https://<this Worker>/shoot-test?key=<SHOOT_TEST_KEY>
// Sends a test alert the same way as the real ones and shows whether ntfy accepted it. Without the right password, or
// with no SHOOT_TEST_KEY set, nothing is sent. The page and the log never include the password or the topic name.
const SHOOT_TEST_PATH = "/shoot-test";

async function shootTest(req, url, env) {
  if (req.method !== "GET") return shootTestPage(405, "Not sent", "Open this address in a browser to send a test alert.");
  // browsers may load a bookmarked address ahead of time; only a real visit should send an alert
  if (/prefetch|prerender|preview/i.test(req.headers.get("Sec-Purpose") || req.headers.get("Purpose") || "")) {
    return shootTestPage(503, "Not sent", "Reload this page to send a test alert.");
  }
  const secret = (env.SHOOT_TEST_KEY || "").trim();
  if (!secret) console.log("Shoot Weather test: no SHOOT_TEST_KEY set; nothing sent");
  if (!secret || !(await shootSameText(url.searchParams.get("key") || "", secret))) {
    return shootTestPage(403, "Refused", "No test alert was sent.");
  }

  let status;
  try {
    status = await shootAlert(env, "Shoot Weather test alert", "This is a test sent from Cloudflare. Real Shoot Weather alerts arrive the same way.");
  } catch (e) {
    console.log("Shoot Weather test: ntfy could not be reached"); // the error text could contain the topic, so leave it out
    return shootTestPage(502, "Not sent", "Cloudflare could not reach ntfy. Try again in a few minutes.");
  }
  if (status === null) return shootTestPage(500, "Not sent", "The SHOOT_NTFY_TOPIC secret is not set in Cloudflare, so real alerts would not be sent either.");
  if (status !== 200) {
    return shootTestPage(502, "Not accepted", `ntfy answered with error ${status}. ` +
      (status === 429 ? "It is limiting how many messages it takes; try again later." : "Check the SHOOT_NTFY_TOPIC secret in Cloudflare."));
  }
  return shootTestPage(200, "Test alert sent", "ntfy accepted it. It should reach your phone within a minute. " +
    "If it does not, check that the ntfy app is subscribed to the same topic as Cloudflare and that its notifications are allowed.");
}

// Compares fixed-length hashes without stopping at the first difference, so the time taken gives nothing away.
async function shootSameText(a, b) {
  const [x, y] = (await Promise.all([a, b].map(t => crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))))).map(h => new Uint8Array(h));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function shootTestPage(status, heading, text) {
  const time = new Date().toLocaleTimeString("en-GB", { timeZone: "Europe/London" });
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>${heading}</title><body style="font:18px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">` +
    `<h1>${heading}</h1><p>${text}</p><p>${time} UK time</p></body></html>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" },
  });
}

function shootUkTime(d) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map(p => [p.type, p.value]));
  return { hour: +parts.hour, minute: +parts.minute };
}

// ---------------------------------------------------------------------------------------------
// Boathouse wind: the lifeboat station's Davis through the official WeatherLink v2 API (https://weatherlink.github.io/v2-api/).
//  /boathouse       the latest reading as JSON: {ok, t (unix), d (degrees), s, g, now (mph), c, w (Celsius)}. s is the 10-minute average,
//                   g the 10-minute high and now the wind speed at that moment. The page shows s and g. Against aprs.fi on 23 Dec 2026 the time,
//                   gust and direction matched; its speed was 1 to 2 mph above s and did not always match now.
//                   c is the air temperature and w the station's own wind chill; null if the station does not send them.
//  /boathouse-test  a page that says whether the two codes work, are the wrong way round, or are refused.
// On Davis's free plan the API gives the "most recent 15 minute record", so a reading can be 15 minutes old or more.
// WeatherLink is called by the 5-minute timer and when a page asks. Answers are reused for 2 minutes (failures 1 minute),
// far inside Davis's limit of 1,000 calls an hour. The codes open every station in the owner's account, so only the
// lifeboat station is ever read, and nothing here shows the codes, the other stations or WeatherLink's own error text.
const WL_API = "https://api.weatherlink.com/v2";
const WL_NAME = /lifeboat|boathouse|rnli/i;
let wlLast = null; // {until, body}
let wlTestLast = null; // {until, page: [status, heading, text]}
let wlStation = null; // station id, once found

class WlError extends Error {
  constructor(message, status) { super(message); this.status = status; } // message is safe to show
}

function wlCodes(env) {
  const key = (env.WEATHERLINK_API_KEY || "").trim(), secret = (env.WEATHERLINK_API_SECRET || "").trim();
  const missing = [!key && "WEATHERLINK_API_KEY", !secret && "WEATHERLINK_API_SECRET"].filter(Boolean);
  if (missing.length) throw new WlError(`Not set in Cloudflare: ${missing.join(" and ")}.`);
  return { key, secret };
}

async function wlGet(path, { key, secret }) {
  let res;
  try {
    res = await fetch(`${WL_API}${path}?api-key=${encodeURIComponent(key)}`, {
      headers: { "X-Api-Secret": secret, Accept: "application/json", "User-Agent": UA },
      redirect: "manual", // never pass the secret on to another address
      signal: AbortSignal.timeout(15e3),
    });
  } catch (e) {
    throw new WlError("WeatherLink could not be reached."); // the original error could contain the key
  }
  if (!res.ok) throw new WlError(`WeatherLink answered with error ${res.status}.`, res.status);
  try { return await res.json(); } catch (e) { throw new WlError("WeatherLink's answer could not be read."); }
}

const wlRefused = e => e.status === 401 || e.status === 403;

async function wlFindStation(env, codes) {
  const set = String(env.WEATHERLINK_STATION_ID || "").trim();
  if (set) return set;
  if (wlStation) return wlStation;
  const all = (await wlGet("/stations", codes)).stations || [];
  const found = all.filter(s => WL_NAME.test(s.station_name || ""));
  if (found.length !== 1) {
    // only in Cloudflare's private log, so the right id can be picked for WEATHERLINK_STATION_ID
    console.log("Boathouse: stations in this account: " + JSON.stringify(all.map(s => [s.station_id, s.station_name])));
    throw new WlError(`The codes work, but ${found.length ? "more than one station looks" : "no station in the account looks"} like the ` +
      "lifeboat station. Cloudflare's log lists the station ids: add the right one as WEATHERLINK_STATION_ID.");
  }
  return wlStation = String(found[0].station_id);
}

// The first usable number among these field names. WeatherLink IP and WeatherLink Live loggers name them differently.
function wlNumber(rec, names, max) {
  for (const n of names) if (typeof rec[n] === "number" && rec[n] >= 0 && rec[n] <= max) return Math.round(rec[n]);
  return null;
}

// A temperature in Celsius to one decimal place. WeatherLink gives Fahrenheit, and below zero is a real reading.
function wlCelsius(rec, names) {
  for (const n of names) if (typeof rec[n] === "number" && rec[n] >= -60 && rec[n] <= 140) return Math.round((rec[n] - 32) / 0.18) / 10;
  return null;
}

function wlReading(current) {
  let best = null;
  const fields = new Set();
  for (const rec of (current.sensors || []).flatMap(x => x.data || [])) {
    for (const n of Object.keys(rec)) if (/^wind_|temp|chill/.test(n)) fields.add(n);
    const now = wlNumber(rec, ["wind_speed", "wind_speed_last"], 250);
    const avg = wlNumber(rec, ["wind_speed_10_min_avg", "wind_speed_avg_last_10_min"], 250);
    if (!rec.ts || (now === null && avg === null) || (best && best.t >= rec.ts)) continue;
    best = {
      ok: true, t: rec.ts, d: wlNumber(rec, ["wind_dir", "wind_dir_last"], 360), s: avg ?? now,
      g: wlNumber(rec, ["wind_gust_10_min", "wind_speed_hi_last_10_min"], 250), now,
      c: wlCelsius(rec, ["temp_out", "temp"]), w: wlCelsius(rec, ["wind_chill"]),
    };
  }
  if (!best) throw new WlError("The codes work, but WeatherLink sent no wind reading for the station.");
  return { reading: best, fields: [...fields].sort() };
}

async function wlFetch(env, codes) {
  return wlReading(await wlGet("/current/" + encodeURIComponent(await wlFindStation(env, codes)), codes));
}

async function boathouse(env) {
  if (!wlLast || Date.now() > wlLast.until) {
    try {
      wlLast = { until: Date.now() + 120e3, body: (await wlFetch(env, wlCodes(env))).reading };
    } catch (e) {
      const error = e instanceof WlError ? e.message : "Unexpected fault.";
      console.log("Boathouse: " + error);
      // keep an earlier good reading: its time shows how old it is
      wlLast = { until: Date.now() + 60e3, body: wlLast && wlLast.body.ok ? wlLast.body : { ok: false, error } };
    }
  }
  return wlLast.body;
}

async function boathouseTest(env) {
  if (!wlTestLast || Date.now() > wlTestLast.until) wlTestLast = { until: Date.now() + 30e3, page: await wlRunTest(env) };
  return shootTestPage(...wlTestLast.page);
}

async function wlRunTest(env) {
  let codes;
  try {
    codes = wlCodes(env);
    const { reading: r, fields } = await wlFetch(env, codes);
    const at = new Date(r.t * 1000).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" });
    return [200, "The codes work", `Boathouse wind at ${at} (${Math.round((Date.now() / 1000 - r.t) / 60)} minutes ago): ` +
      `${r.s} mph average, gust ${r.g ?? "not given"}${r.g === null ? "" : " mph"}, from ${r.d ?? "no direction"}${r.d === null ? "" : "&deg;"}. ` +
      `Air temperature ${r.c === null ? "not given" : r.c + "&deg;C"}, wind chill ${r.w === null ? "not given" : r.w + "&deg;C"}.` +
      `</p><p><small>Wind and temperature fields received: ${fields.join(", ")}</small>`];
  } catch (e) {
    if (!(e instanceof WlError)) return [500, "Not working yet", "Unexpected fault in the Worker."];
    if (!codes || !wlRefused(e)) return [502, "Not working yet", e.message];
  }
  // Refused: try them the other way round. Both codes only ever go to WeatherLink, which issued them.
  try {
    await wlGet("/stations", { key: codes.secret, secret: codes.key });
    return [502, "The codes are the wrong way round", "Swap the values of WEATHERLINK_API_KEY and WEATHERLINK_API_SECRET in Cloudflare, then open this page again."];
  } catch (e) {
    if (!wlRefused(e)) return [502, "Codes refused", `WeatherLink refused the codes as they are set. Trying them the other way round did not give a clear answer: ${e.message}`];
    return [502, "Codes refused", "WeatherLink refused the codes both ways round. Check that both are v2 codes (a v1 token does not work here) and that each was copied in full."];
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === SHOOT_TEST_PATH) return shootTest(req, url, env);
    if (url.pathname === '/boathouse-test') return boathouseTest(env);
    const cors = { 'Access-Control-Allow-Origin': ALLOW, 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET' } });
    if (url.pathname === '/boathouse') {
      return new Response(JSON.stringify(await boathouse(env)), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' } });
    }
    if (!last || Date.now() > last.until) {
      const { ttl, body } = await latest(env);
      hist = null; // the timer may have added readings
      if (body.ok) {
        await addReading(env, body).catch(e => console.log('history save failed: ' + e));
      }
      // keep an earlier good answer if both feeds fail this time, and try again after a minute
      last = { until: Date.now() + (body.ok ? ttl : 60e3), body: body.ok || !last ? body : last.body };
    }
    const h = await loadHist(env);
    return new Response(JSON.stringify({ ...last.body, h }), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' } });
  },

  async scheduled(event, env, ctx) {
    if (event.cron === SHOOT_WEATHER_CRON) {
      if (!env.SHOOT_GH_TOKEN) return console.log('SHOOT_GH_TOKEN secret missing; Shoot Weather not started');
      ctx.waitUntil(shootWeatherScheduled(event, env).catch(e => console.log('Shoot Weather error: ' + e)));
      return;
    }
    if (event.cron === DAVIS_CRON) {
      ctx.waitUntil(collect(env).catch(e => console.log('Boathouse history not saved: ' + e)));
      return;
    }
    const file = JOBS[event.cron];
    if (!file) return console.log('No job for timer ' + event.cron);
    if (!env.GH_TOKEN) return console.log('GH_TOKEN secret missing; ' + file + ' not started');
    ctx.waitUntil(startJob(env, file));
  },
};
