// Cloudflare Worker: latest reading of the Llandudno RNLI Davis station (CWOP FW4340) from the aprs.fi API.
// Paste this into a Cloudflare Worker and add the aprs.fi API key as a SECRET named APRS_KEY.
// The key is never in this repository or the web page.
//
// Kept within the aprs.fi API terms (https://aprs.fi/page/api):
//  - it only calls aprs.fi when a visitor's page asks for the reading (no background polling, no archive);
//  - each answer is reused for 5 minutes, so many visitors cause at most one aprs.fi call per 5 minutes;
//  - the page credits aprs.fi with a link.
const ALLOW = 'https://geoffcowen.github.io';
const UA = 'llandudno-tide-page/1.0 (+https://geoffcowen.github.io/weather/)';
const TTL = 300e3; // 5 minutes
let last = null; // {at, body}  (best-effort cache inside this Worker)

export default {
  async fetch(req, env) {
    const cors = { 'Access-Control-Allow-Origin': ALLOW, 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET' } });
    if (!last || Date.now() - last.at > TTL) {
      let body;
      try {
        const u = 'https://api.aprs.fi/api/get?name=FW4340&what=wx&format=json&apikey=' + encodeURIComponent(env.APRS_KEY || '');
        const r = await fetch(u, { headers: { 'User-Agent': UA } });
        const j = await r.json();
        const e = j && j.result === 'ok' && j.entries && j.entries[0];
        const mph = v => (v == null || v === '' ? null : Math.round(parseFloat(v) * 2.236936)); // aprs.fi gives m/s
        body = e
          ? { ok: true, t: parseInt(e.time, 10), d: e.wind_direction != null && e.wind_direction !== '' ? Math.round(parseFloat(e.wind_direction)) : null, s: mph(e.wind_speed), g: mph(e.wind_gust), c: e.temp != null ? parseFloat(e.temp) : null }
          : { ok: false, error: (j && j.description) || 'no data' };
      } catch (ex) {
        body = { ok: false, error: String(ex) };
      }
      // keep an earlier good answer if aprs.fi fails this time
      if (body.ok || !last) last = { at: Date.now(), body: JSON.stringify(body) };
      else last.at = Date.now() - TTL + 60e3; // retry a failed refresh after a minute
    }
    return new Response(last.body, { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' } });
  },
};
