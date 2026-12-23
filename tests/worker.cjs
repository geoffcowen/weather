// Checks the Cloudflare Worker with made-up answers from WeatherLink, aprs.fi, GitHub and ntfy; nothing real is contacted.
// Run by hand: node tests/worker.cjs [path to an older worker file]
// With an older file, it also checks that the tide and wind timers and the Shoot Weather alerts still behave the same.
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const FILE = path.join(__dirname, '..', 'worker', 'fw4340-worker.js');
let n = 0;
const load = async f => (await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(f, 'utf8') + `\n// copy ${n++}`).toString('base64'))).default;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const KEY = 'made-up-key', SECRET = 'made-up-secret', GARDEN = 'Private Garden';
const NOW = Math.floor(Date.now() / 1000);
const IP = { ts: NOW - 600, wind_speed: 11, wind_speed_10_min_avg: 9, wind_gust_10_min: 17, wind_dir: 253, temp_out: 46.4, wind_chill: 30.2 };
const LIVE = { ts: NOW - 60, wind_speed_last: 12.4, wind_speed_avg_last_10_min: 8.6, wind_speed_hi_last_10_min: 19, wind_dir_last: 180, temp: 50 };
const STATIONS = [{ station_id: 1, station_name: GARDEN }, { station_id: 2, station_name: 'Llandudno Lifeboat Station' }];

let calls, logs;
async function run(worker, env, where, answer) {
  calls = []; logs = [];
  const real = [globalThis.fetch, console.log];
  globalThis.fetch = async (u, o = {}) => { calls.push([String(u), o.method || 'GET', o.body || null, o.headers || {}]); return answer(new URL(u), o); };
  console.log = m => logs.push(String(m));
  try {
    if (where.cron) {
      const jobs = [];
      let error = null;
      await worker.scheduled(where, env, { waitUntil: p => jobs.push(p) });
      await Promise.all(jobs).catch(e => { error = String(e); });
      return { error };
    }
    const r = await worker.fetch(new Request('https://worker.test' + where), env, {});
    return { status: r.status, text: await r.text(), cors: r.headers.get('Access-Control-Allow-Origin') };
  } finally { [globalThis.fetch, console.log] = real; }
}
const weatherlink = ({ stations = STATIONS, data = [IP], fail, key = KEY, secret = SECRET } = {}) => (u, o) => {
  assert.equal(u.origin, 'https://api.weatherlink.com');
  assert.equal(o.redirect, 'manual');
  if (fail) return fail(u);
  if (u.searchParams.get('api-key') !== key || o.headers['X-Api-Secret'] !== secret) return json({ message: 'bad ' + u.href }, 401);
  if (u.pathname === '/v2/stations') return json({ stations });
  assert.equal(u.pathname, '/v2/current/2', 'only the lifeboat station may be read');
  return json({ sensors: [{ data: [{ ts: NOW, bar: 30 }] }, { data }] });
};
const ENV = { WEATHERLINK_API_KEY: KEY, WEATHERLINK_API_SECRET: SECRET };

(async () => {
  let passed = 0;
  const check = async (name, f) => { await f(); passed++; console.log('ok  ' + name); };
  const get = async (where, env, answer) => {
    const r = await run(await load(FILE), env, where, answer);
    for (const s of [KEY, SECRET, encodeURIComponent(KEY)]) assert(!(r.text + logs.join()).includes(s), 'a code was shown');
    assert(!r.text.includes(GARDEN), 'another station was shown');
    return r;
  };
  const reading = async (opts, env = ENV) => JSON.parse((await get('/boathouse', env, weatherlink(opts))).text);

  await check('reads a WeatherLink IP record', async () => assert.deepEqual(await reading(), { ok: true, t: IP.ts, d: 253, s: 9, g: 17, now: 11, c: 8, w: -1 }));
  await check('reads a WeatherLink Live record', async () => assert.deepEqual(await reading({ data: [LIVE] }), { ok: true, t: LIVE.ts, d: 180, s: 9, g: 19, now: 12, c: 10, w: null }));
  await check('calm is a reading, blanks are not', async () => {
    assert.deepEqual(await reading({ data: [{ ts: NOW, wind_speed: 0, wind_speed_10_min_avg: 0, wind_gust_10_min: null, wind_dir: null }] }), { ok: true, t: NOW, d: null, s: 0, g: null, now: 0, c: null, w: null });
    assert.equal((await reading({ data: [{ ts: NOW, wind_speed: null }] })).ok, false);
  });
  await check('codes pasted with stray spaces still work', async () => assert.equal((await reading({}, { WEATHERLINK_API_KEY: ` ${KEY}\n`, WEATHERLINK_API_SECRET: SECRET + ' ' })).ok, true));
  await check('no clear lifeboat station: says so, ids only in the log', async () => {
    const r = await reading({ stations: [STATIONS[0]] });
    assert.match(r.error, /WEATHERLINK_STATION_ID/); assert(logs.join().includes(GARDEN));
    assert.equal((await reading({ stations: [] }, { ...ENV, WEATHERLINK_STATION_ID: '2' })).ok, true);
  });
  await check('reuses an answer, and keeps the last good one when WeatherLink fails', async () => {
    const w = await load(FILE), realNow = Date.now;
    const a = await run(w, ENV, '/boathouse', weatherlink());
    await run(w, ENV, '/boathouse', weatherlink()); assert.equal(calls.length, 0);
    Date.now = () => realNow() + 121e3;
    try { const b = await run(w, ENV, '/boathouse', weatherlink({ fail: () => json({}, 500) })); assert.equal(calls.length, 1); assert.equal(b.text, a.text); } finally { Date.now = realNow; }
  });
  const page = async (env, opts, heading) => { const r = await get('/boathouse-test', env, weatherlink(opts)); assert(r.text.includes(`<h1>${heading}</h1>`), r.text); return r; };
  await check('test page: codes work', async () => assert.match((await page(ENV, {}, 'The codes work')).text, /10 minutes ago\): 9 mph average, gust 17 mph, from 253&deg;\. Air temperature 8&deg;C, wind chill -1&deg;C/));
  await check('test page: wrong way round', () => page({ WEATHERLINK_API_KEY: SECRET, WEATHERLINK_API_SECRET: KEY }, {}, 'The codes are the wrong way round'));
  await check('test page: refused both ways', () => page(ENV, { key: 'x' }, 'Codes refused'));
  await check('test page: a code missing', async () => assert.match((await page({ WEATHERLINK_API_KEY: KEY }, {}, 'Not working yet')).text, /Not set in Cloudflare: WEATHERLINK_API_SECRET\./));
  await check('test page: WeatherLink down, or an error that quotes the key', async () => {
    await page(ENV, { fail: () => json({}, 503) }, 'Not working yet');
    await page(ENV, { fail: u => { throw new Error('failed: ' + u.href); } }, 'Not working yet');
  });

  // The tide page's reading and its history. aprs.fi stamps the same reading a second later and gives a slightly different speed.
  const T = 1798040700, CRON = { cron: '*/5 * * * *' };
  const kv = (list = []) => { const s = { v: JSON.stringify(list), writes: 0 }; return { s, get: async () => JSON.parse(s.v), put: async (k, v) => { s.v = v; s.writes++; } }; };
  const both = ({ wl, aprs }) => (u, o) => {
    if (u.host === 'api.aprs.fi') return aprs ? json({ result: 'ok', entries: [{ time: String(aprs), wind_direction: '223', wind_speed: '8.94', wind_gust: '14.75' }] }) : json({ result: 'fail', description: 'down' });
    return wl ? weatherlink({ data: [{ ...IP, ts: wl }] })(u, o) : json({}, 500);
  };
  const at = async (t, f) => { const c = Date.now; Date.now = () => t * 1000; try { return await f(); } finally { Date.now = c; } };
  const askedAprs = () => calls.some(q => q[0].includes('aprs.fi'));

  await check('timer keeps every reading with nobody on the page, one save per reading, never asking aprs.fi', async () => {
    const w = await load(FILE), store = kv(), env = { ...ENV, APRS_KEY: 'a', DAVIS_KV: store };
    for (let m = 0; m <= 120; m += 5) await at(T + m * 60 + 30, async () => {
      await run(w, env, CRON, both({ wl: m === 30 ? 0 : T + Math.floor(m / 15) * 900 + 4, aprs: T + m * 60 })); // one call fails
      assert(!askedAprs());
    });
    assert.deepEqual(JSON.parse(store.s.v).map(r => r[0]), [...Array(9)].map((_, i) => T + i * 900 + 4));
    assert.equal(store.s.writes, 9);
    const visitor = await at(T + 7300, () => load(FILE).then(v => run(v, env, '/', both({ wl: T + 7204, aprs: T + 7205 }))));
    const j = JSON.parse(visitor.text);
    assert.equal(j.h.length, 9); assert.equal(j.src, 'weatherlink'); assert.equal(j.s, 9); assert(!askedAprs());
  });
  await check('a visitor sees readings the timer saved in another copy of the Worker', async () => {
    const a = await load(FILE), b = await load(FILE), env = { ...ENV, DAVIS_KV: kv() };
    await at(T + 60, () => run(a, env, '/', both({ wl: T + 4 })));
    for (const m of [15, 30]) await at(T + m * 60 + 60, () => run(b, env, CRON, both({ wl: T + m * 60 + 4 })));
    assert.equal(JSON.parse((await at(T + 1900, () => run(a, env, '/', both({ wl: T + 1804 })))).text).h.length, 3);
  });
  await check('aprs.fi steps in when WeatherLink fails or stops, and hands back without doubling a reading', async () => {
    for (const wl of [0, T - 3600]) {
      const w = await load(FILE), env = { ...ENV, APRS_KEY: 'a', DAVIS_KV: kv() };
      const j = JSON.parse((await at(T + 60, () => run(w, env, '/', both({ wl, aprs: T + 5 })))).text);
      assert.deepEqual([j.ok, j.src, j.t, j.s, j.g], [true, 'aprs', T + 5, 20, 33]);
      await at(T + 100, () => run(w, env, '/', both({ wl, aprs: T + 5 }))); assert(!askedAprs(), 'aprs.fi asked again within 5 minutes');
      const k = JSON.parse((await at(T + 400, () => run(w, env, '/', both({ wl: T + 4, aprs: T + 5 })))).text);
      assert.deepEqual([k.src, k.h.length], ['weatherlink', 1]);
    }
  });
  await check('both feeds down: an old WeatherLink reading keeps its own time; with none, says no', async () => {
    const env = { ...ENV, DAVIS_KV: kv() };
    assert.equal(JSON.parse((await at(T + 60, async () => run(await load(FILE), env, '/', both({ wl: T - 7200 })))).text).t, T - 7200);
    assert.equal(JSON.parse((await at(T + 60, async () => run(await load(FILE), env, '/', both({})))).text).ok, false);
  });

  if (process.argv[2]) {
    const env = { APRS_KEY: 'a', GH_TOKEN: 'b', SHOOT_GH_TOKEN: 'c', SHOOT_NTFY_TOPIC: 'd', SHOOT_TEST_KEY: 'e' };
    const others = mode => (u, o) => {
      if (u.host === 'ntfy.sh') return new Response('', { status: 200 });
      if (o.method === 'POST') return new Response(null, { status: 204 });
      if (mode === 'token') return json({}, 401);
      if (u.pathname.endsWith('/runs')) return json({ workflow_runs: mode === 'none' ? [] : [{ status: 'completed', conclusion: mode === 'ok' ? 'success' : 'failure' }] });
      return json([{ commit: { committer: { date: '2027-07-01T23:00:00Z' } } }]);
    };
    const SHOOT = '0,10,25 6,7,11,12,17,18 * * *', slot = (cron, t) => ({ cron, scheduledTime: Date.parse(t) });
    const cases = ['/shoot-test', '/shoot-test?key=e', slot('7 3 * * *', '2027-01-05T03:07Z'), slot('20 */3 * * *', '2027-01-05T03:20Z')];
    for (const d of ['2027-01-05', '2027-07-01']) for (const h of ['06', '07', '11', '12', '17', '18']) for (const m of ['00', '10', '25']) cases.push(slot(SHOOT, `${d}T${h}:${m}Z`));
    let compared = 0, alerts = 0;
    for (const c of cases) for (const mode of ['ok', 'failed', 'none', 'token']) {
      const seen = [];
      const clock = Date.now, fixed = c.scheduledTime || clock(); // both copies see the same time
      Date.now = () => fixed;
      try { for (const f of [process.argv[2], FILE]) seen.push(JSON.stringify([await run(await load(f), env, c, others(mode)), calls, logs]).replace(/\d\d:\d\d:\d\d UK time/, '')); } finally { Date.now = clock; }
      assert.equal(seen[1], seen[0]); compared++;
      if (c.cron === SHOOT && calls.some(q => q[0].includes('ntfy.sh'))) alerts++;
    }
    assert(alerts > 0);
    passed++; console.log(`ok  same as the older worker in ${compared} cases, ${alerts} of them Shoot Weather alerts`);
  }
  console.log(`${passed} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
