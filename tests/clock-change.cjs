// Checks every time on the page either side of the 2027 clock changes (28 March, 31 October), using made-up data.
// Run by hand: node tests/clock-change.cjs [path to index.html]   (needs Playwright with Chromium)
// The expected answers are worked out here from GMT, without using any of the page's own code.
const fs = require('fs'), path = require('path'), { chromium } = require('playwright');
const HTML = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const MIN = 6e4, H = 36e5, DAY = 864e5;
const BST0 = Date.parse('2027-03-28T01:00Z'), BST1 = Date.parse('2027-10-31T01:00Z');
const uk = t => new Date(t + (t >= BST0 && t < BST1 ? H : 0)).toISOString(); // UK clock reading, in ISO form
const day = t => uk(t).slice(0, 10), hm = t => uk(t).slice(11, 16), gmt = t => new Date(t).toISOString();

// A high or low water every 6 h 12.6 min from a fixed start; heights drift so that every tide is different
const T0 = Date.parse('2026-12-01T02:00Z');
const tides = (from, to, lag) => {
  const out = [];
  for (let i = 0; ; i++) {
    const t = T0 + lag * MIN + Math.round(i * 372.6) * MIN;
    if (t >= to) return out;
    if (t >= from) out.push({ t, hw: i % 2 === 1, y: +(i % 2 ? 6.5 + (i % 23) / 20 : 0.6 + (i % 19) / 20).toFixed(2) });
  }
};
const LAG = { llandudno: 0, conwy: 12, liverpool: 34 };
const gmtMidnight = t => Math.floor(t / DAY) * DAY;
const tidesJson = (now, own) => {
  const o = { updated: gmt(now) };
  for (const k in LAG) {
    o[k] = {};
    for (const e of tides(gmtMidnight(now) - DAY, gmtMidnight(now) + 7 * DAY, LAG[k])) (o[k][gmt(e.t).slice(0, 10)] ||= []).push([gmt(e.t).slice(11, 16), e.y]);
  }
  if (own) o.llandudno = {}; // proves the page is not using these when it has our own tides
  return o;
};
const yearJson = y => { // our own tides, one file per year
  const o = {};
  for (const e of tides(Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1), 0)) (o[gmt(e.t).slice(0, 10)] ||= []).push([gmt(e.t).slice(11, 16), e.y]);
  return { llandudno: o };
};
const speed = t => 5 + Math.round(t / H) % 40; // knots; tells us which real hour a figure belongs to
const windJson = now => {
  const h0 = Math.floor(now / H) * H - 24 * H, ts = Array.from({ length: 96 }, (_, i) => h0 + i * H);
  return { updated: gmt(now), source: 'Open-Meteo', wind: { t: ts.map(t => uk(t).slice(0, 16)), s: ts.map(speed), g: ts.map(t => speed(t) + 5), d: ts.map(() => 0), c: ts.map(() => 8) } };
};

const CUM = [0, 1, 3, 6, 9, 11, 12];
const heightAt = now => {
  const E = tides(now - DAY, now + DAY, 0), i = E.findIndex(e => e.t > now), a = E[i - 1], b = E[i];
  const u = (now - a.t) / (b.t - a.t) * 6, j = Math.floor(u);
  return a.y + (b.y - a.y) * (CUM[j] + (CUM[j + 1] - CUM[j]) * (u - j)) / 12;
};

const CASES = [ // [real time loaded, real time looked at (page left open until then), true if our own tides fail to load]
  ['2026-12-22T18:00Z'], ['2026-12-22T18:00Z', null, true], ['2026-12-31T23:30Z'], ['2027-01-01T00:30Z'], ['2026-12-31T22:00Z', '2027-01-01T09:00Z'], ['2027-03-27T12:00Z'], ['2027-03-27T23:30Z'], ['2027-03-28T00:30Z'], ['2027-03-28T01:05Z'], ['2027-03-28T12:00Z'],
  ['2027-03-28T22:30Z'], ['2027-03-28T23:30Z'], ['2027-03-29T12:00Z'], ['2027-07-01T12:00Z'], ['2027-07-01T23:30Z'],
  ['2027-10-30T12:00Z'], ['2027-10-30T23:30Z'], ['2027-10-31T00:30Z'], ['2027-10-31T01:30Z'], ['2027-10-31T12:00Z'], ['2027-10-31T23:30Z'],
  ['2027-11-01T12:00Z'], ['2027-03-27T22:00Z', '2027-03-28T09:00Z'], ['2027-10-30T22:00Z', '2027-10-31T09:00Z'],
];

(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const [load, look, noOwn] of CASES) {
    const t0 = Date.parse(load), now = Date.parse(look || load), errs = [];
    const page = await (await browser.newContext({ timezoneId: 'America/New_York', viewport: { width: 1200, height: 900 } })).newPage(); // not UK, to prove the device's own zone does not matter
    page.on('pageerror', e => errs.push('page error: ' + e.message));
    await page.clock.setFixedTime(t0);
    let clock = t0;
    await page.route('**/*', r => {
      const u = r.request().url(), json = o => r.fulfill({ json: o, headers: { 'Access-Control-Allow-Origin': '*' } });
      if (u.includes('our-tides/')) return noOwn ? r.fulfill({ status: 404 }) : json(yearJson(+u.match(/(\d+)\.json/)[1]));
      if (u.includes('tides.json')) return json(tidesJson(t0, !noOwn));
      if (u.includes('wind.json')) return json(windJson(t0));
      if (u.includes('davis.json')) return json({ readings: [] });
      if (u.includes('workers.dev')) return json({ ok: true, t: (clock - 10 * MIN) / 1000, d: 270, s: 12, g: 20, c: 8, h: [[(clock - 40 * MIN) / 1000, 270, 10, 15]] });
      return u.startsWith('http://page.test/') ? r.fulfill({ contentType: 'text/html', body: HTML }) : r.abort();
    });
    await page.goto('http://page.test/');
    await page.waitForFunction(() => document.querySelector('#davisTile b')?.textContent.includes('mph'));
    if (look) { clock = now; await page.clock.setFixedTime(now); await page.evaluate(() => { tick(); davisRelay(); }); await page.waitForTimeout(300); }

    const eq = (what, got, want) => { got = JSON.stringify(got); want = JSON.stringify(want); if (got !== want) errs.push(`${what}: page ${got.slice(0, 200)}, should be ${want.slice(0, 200)}`); };
    const text = sel => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' '));
    const show = (tab, mode) => page.evaluate(([t, m]) => { tab = t; mode = m; render(); }, [tab, mode]);
    const rows = sel => page.$$eval(sel + ' tr', rs => rs.map(r => [...r.cells].map(c => c.innerText.trim())));
    const today = day(now), next = tides(now + 1, now + DAY, 0)[0];
    const dayTides = (d, lag = 0) => tides(now - 2 * DAY, now + 10 * DAY, lag).filter(e => day(e.t) === d);
    const hours = Array.from({ length: 60 }, (_, i) => Math.floor(now / H) * H + (i - 30) * H).filter(t => day(t) === today);

    eq('date', (await text('#date .dlong')).match(/\d+/)[0], String(+today.slice(8)));
    const tiles = await page.$$eval('#glance .tile', ts => ts.map(t => t.innerText.replace(/\s+/g, ' ')));
    eq('tide now', tiles[0].match(/Tide now ([\d.]+) m/)[1], heightAt(now).toFixed(1));
    eq('next tide', tiles[0].match(/[HL]W .*\)/)[0], `${next.hw ? 'HW' : 'LW'} ${hm(next.t)} (${next.y.toFixed(1)} m)`);
    const ws = speed(Math.floor(now / H) * H), ws1 = speed(Math.floor(now / H) * H + H), f = now % H / H;
    eq('forecast wind now', +tiles[2].match(/(\d+) kn/)[1], Math.round(ws + (ws1 - ws) * f));

    await show('tides', 'day');
    eq('day tide list', (await page.$$eval('#ev > div', ds => ds.map(d => d.querySelector('b').innerText + ' ' + d.lastElementChild.innerText))), dayTides(today).map(e => `${hm(e.t)} ${e.y.toFixed(1)} m`));
    eq('tide source note', (await text('#srcnote')).includes('Admiralty EasyTide'), !!noOwn);
    await show('tides', '12');
    const h0 = Math.floor(now / H) * H;
    eq('12-hour tide list', await page.$$eval('#ev b', bs => bs.map(b => b.innerText)), tides(h0 - H, h0 + 12 * H, 0).map(e => hm(e.t)));
    await show('wind', 'day');
    eq('day wind table', (await rows('#wind')).slice(1).filter(r => !r[0].includes('+1d')).map(r => r[0] + ' ' + r[1].split(' ')[0]), hours.map(t => `${hm(t)} ${speed(t)}`));
    await show('moon', 'day');
    const D = Array.from({ length: 6 }, (_, k) => new Date(Date.parse(today) + k * DAY).toISOString().slice(0, 10)), moon = (await rows('#moon')).slice(-14);
    eq('moon table', moon.slice(0, 6).map(r => +r[0].match(/\d+/)[0] + ' ' + r[4]), D.map(d => { const y = dayTides(d).map(e => e.y); return +d.slice(8) + ' ' + (Math.max(...y) - Math.min(...y)).toFixed(1); }));
    await show('davis', '12');
    eq('Davis readings', (await rows('#davis')).slice(1).map(r => r[0]).slice(0, 2), [hm(now - 10 * MIN) + ' · latest', hm(now - 40 * MIN)]);
    await page.evaluate(() => { lesUser = false; });
    await show('les', '12');
    const L = tides(now - DAY, now + 2 * DAY, LAG.liverpool), near = L.reduce((a, b) => Math.abs(b.t - now) < Math.abs(a.t - now) ? b : a), i = L.indexOf(near), lw = near.hw ? L[i - 1] : near, hw = L[L.indexOf(lw) + 1];
    const dw = t => { const k = (Date.parse(day(t)) - Date.parse(today)) / DAY; return { 0: 'Today', 1: 'Tomorrow', '-1': 'Yesterday' }[k]; };
    const les = await text('#les');
    eq('Conwy page clock', les.match(/Now (\d\d:\d\d)/)[1], hm(now));
    eq('Conwy page references', [...les.matchAll(/Reference: Liverpool ([HL]W \d\d:\d\d · \w+)/g)].map(m => m[1]), [`LW ${hm(lw.t)} · ${dw(lw.t)}`, `HW ${hm(hw.t)} · ${dw(hw.t)}`]);
    eq('Conwy page real tides', [...les.matchAll(/Real Conwy [HL]W: [\d.]+ m at (\d\d:\d\d)/g)].map(m => m[1]), [lw, hw].map(e => hm(e.t - (LAG.liverpool - LAG.conwy) * MIN)));

    if (errs.length) bad++;
    console.log(`${errs.length ? 'WRONG' : 'ok   '} ${uk(now).slice(0, 16).replace('T', ' ')} UK${look ? ' (page left open since the evening before)' : ''}${noOwn ? ' (our own tides missing)' : ''}${errs.map(e => '\n        ' + e).join('')}`);
    await page.context().close();
  }
  await browser.close();
  console.log(bad ? `${bad} of ${CASES.length} times had something wrong` : `All ${CASES.length} times right`);
  process.exit(bad ? 1 : 0);
})();
