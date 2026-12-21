// Cloudflare Worker for the Llandudno tide page (https://geoffcowen.github.io/weather/).
//
// It does two jobs:
//  1. Davis relay: the latest reading of the Llandudno RNLI Davis station (CWOP FW4340) from the aprs.fi API,
//     plus a shared history of readings (last 24 hours) so every visitor sees the same graph.
//  2. Timers: starts the GitHub "Refresh tides" and "Refresh wind" jobs on time, because GitHub's own
//     schedule has not been starting them.
//
// Settings in Cloudflare (Worker -> Settings):
//  - Secret APRS_KEY: the aprs.fi API key.
//  - Secret GH_TOKEN: a fine-grained GitHub token for geoffcowen/weather only, permission Actions: read and write.
//  - KV namespace binding DAVIS_KV: a KV store that holds the shared Davis history.
//  - Cron Triggers: "7 3 * * *" (tides) and "20 */3 * * *" (wind).
// None of the keys are in this repository or the web page. Each part simply switches off if its setting is missing.
//
// Kept within the aprs.fi API terms (https://aprs.fi/page/api):
//  - aprs.fi is only called when a visitor's page asks for the reading (no background polling, no timers);
//  - each answer is reused for 5 minutes, so many visitors cause at most one aprs.fi call per 5 minutes;
//  - the history is only the readings those visitor requests fetched, so it has gaps when nobody has the page open;
//  - the page credits aprs.fi with a link.
const ALLOW = 'https://geoffcowen.github.io';
const UA = 'llandudno-tide-page/1.0 (+https://geoffcowen.github.io/weather/)';
const TTL = 300e3; // 5 minutes
const KEEP = 24 * 3600; // history kept, seconds
const REPO = 'geoffcowen/weather';
const JOBS = { '7 3 * * *': 'refresh-tides.yml', '20 */3 * * *': 'refresh-wind.yml' };
let last = null; // {at, body} best-effort cache inside this Worker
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
  if (h.length && h[h.length - 1][0] >= r.t) return; // not a new reading
  h.push([r.t, r.d, r.s, r.g]);
  hist = h.filter(q => q[0] >= r.t - KEEP);
  if (env.DAVIS_KV) await env.DAVIS_KV.put('history', JSON.stringify(hist));
}

async function latest(env) {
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
    return { ok: false, error: String(ex) };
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

export default {
  async fetch(req, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': ALLOW, 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET' } });
    if (!last || Date.now() - last.at > TTL) {
      const body = await latest(env);
      if (body.ok) {
        await addReading(env, body).catch(e => console.log('history save failed: ' + e));
      }
      // keep an earlier good answer if aprs.fi fails this time
      if (body.ok || !last) last = { at: Date.now(), body };
      else last.at = Date.now() - TTL + 60e3; // retry a failed refresh after a minute
    }
    const h = await loadHist(env);
    return new Response(JSON.stringify({ ...last.body, h }), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' } });
  },

  async scheduled(event, env, ctx) {
    const file = JOBS[event.cron];
    if (!file) return console.log('No job for timer ' + event.cron);
    if (!env.GH_TOKEN) return console.log('GH_TOKEN secret missing; ' + file + ' not started');
    ctx.waitUntil(startJob(env, file));
  },
};
