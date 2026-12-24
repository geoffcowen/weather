// Checks that the page warns, and never shows a made-up tide, when our own tide files are missing, broken or run out.
// Run by hand: node tests/tide-warning.cjs [folder for screenshots]   (needs Playwright with Chromium)
const fs = require('fs'), path = require('path'), { chromium } = require('playwright');
const root = path.join(__dirname, '..'), HTML = fs.readFileSync(path.join(root, 'index.html'), 'utf8'), shots = process.argv[2];
const year = y => { const f = path.join(root, `data/our-tides/${y}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
const edit = fn => y => { const o = year(y); if (o) fn(o.llandudno); return o; };
const NONE = 'Tide times are not available', PART = 'Tide times are only available up to', SOON = 'run out on', NOW = '2027-01-10T12:00Z';
const FAULTS = [ // [name, time, year => file (null: not found, text: not JSON), start of the warning ('' for none), is a tide height shown now?]
  ['all well', NOW, year, '', true],
  ['files missing', NOW, () => null, NONE, false],
  ['files are not JSON', NOW, () => '<html>oops', NONE, false],
  ['file is null inside', NOW, () => ({ llandudno: null }), NONE, false],
  ['days are not lists', NOW, edit(d => { for (const k in d) d[k] = 'x'; }), NONE, false],
  ['heights are text', NOW, edit(d => { for (const k in d) d[k].forEach(e => { e[1] = String(e[1]); }); }), NONE, false],
  ['heights impossible', NOW, edit(d => { for (const k in d) d[k].forEach(e => { e[1] += 50; }); }), NONE, false],
  ['heights all the same', NOW, edit(d => { for (const k in d) d[k].forEach(e => { e[1] = 4; }); }), NONE, false],
  ['today missing', NOW, edit(d => { delete d['2027-01-10']; }), NONE, false],
  ['tomorrow missing', NOW, edit(d => { delete d['2027-01-11']; }), PART, true],
  ['one tide missing tomorrow', NOW, edit(d => { d['2027-01-11'].splice(1, 1); }), PART, true],
  ['next year missing, New Year\'s Eve', '2026-12-31T12:00Z', y => y === 2026 ? year(y) : null, PART, true],
  ['next year missing, 20 December', '2026-12-20T12:00Z', y => y === 2026 ? year(y) : null, SOON, true],
  ['next year missing, 1 December', '2026-12-01T12:00Z', y => y === 2026 ? year(y) : null, '', true],
  ['last file run out', '2032-01-03T12:00Z', year, NONE, false],
];
(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const [name, at, file, warn, shown] of FAULTS) {
    const errs = [], page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let broken = true;
    page.on('pageerror', e => errs.push('page error: ' + e.message));
    await page.clock.setFixedTime(new Date(at));
    await page.route('**/*', r => {
      const u = r.request().url(), m = u.match(/our-tides\/(\d+)\.json/);
      if (m) { const f = broken ? file(+m[1]) : year(+m[1]); return f === null ? r.fulfill({ status: 404 }) : typeof f === 'string' ? r.fulfill({ body: f }) : r.fulfill({ json: f }); }
      return u === 'http://page.test/' ? r.fulfill({ contentType: 'text/html', body: HTML }) : r.abort();
    });
    await page.goto('http://page.test/');
    await page.waitForSelector('#davisTile');
    const show = t => page.evaluate(t => { tab = t; render(); }, t), text = s => page.$eval(s, e => e.innerText);
    for (const t of ['glance', 'tides', 'moon']) {
      await show(t);
      const got = await text('#tidewarn');
      if (warn ? !got.includes(warn) : got) errs.push(`${t} warning: "${got}"`);
    }
    await show('tides');
    if (!shown && (/\d\d:\d\d/.test(await text('#ev')) || await page.$('#chart-t path') || (await text('#legs')).trim())) errs.push('tides are shown on the Tides tab');
    await show('glance');
    const tile = await text('#glance .tile .half');
    if (/\d\.\d m/.test(tile) !== shown) errs.push('tide now: ' + tile);
    if (shots) await page.screenshot({ path: path.join(shots, name.replace(/\W+/g, '-') + '.png') });
    // a page left open picks up mended files by itself
    if (warn && year(+at.slice(0, 4))) {
      broken = false;
      await page.clock.setFixedTime(new Date(Date.parse(at) + 6 * 6e4));
      await page.evaluate(() => tick());
      await page.waitForFunction(() => !document.getElementById('tidewarn').textContent, null, { timeout: 5000 }).catch(() => errs.push('warning still there after the files were mended'));
    }
    if (errs.length) bad++;
    console.log(`${errs.length ? 'WRONG' : 'ok   '} ${name}${errs.map(e => '\n        ' + e).join('')}`);
    await page.close();
  }
  await browser.close();
  console.log(bad ? `${bad} of ${FAULTS.length} wrong` : `All ${FAULTS.length} right`);
  process.exit(bad ? 1 : 0);
})();
