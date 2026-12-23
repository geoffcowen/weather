// Calculates Llandudno high and low waters and writes one file per year: data/our-tides/<year>.json
// Run: node make_tides.mjs [first year] [last year]     (no years given: this year and the next five)
// Same layout as data/tides.json: {date: [[time, height in m], ...]}. Dates and times are GMT all year, never British Summer Time.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createTidePredictor } from '@neaps/tide-predictor';

// Height of mean sea level above chart datum, in metres. Set so that the average height matches 39 Admiralty EasyTide
// high and low waters, 20 to 29 December 2026 (4.052). Ralph's XTide feed over all of 2026 gives 4.063.
const LEVEL = 4.05;

// The constants (TICON-4) and the calculator disagree about where M3 starts: the calculator adds half a turn, the constants
// do not. NOAA's constants agree with TICON-4 on M3 at 14 of 15 shared US ports, so the half turn is taken out here.
// Without this, day and night high waters come out about 7 cm wrong in opposite directions.
const PHASE_FIX = { M3: 180 };

const here = new URL('.', import.meta.url);
const constants = readFileSync(new URL('constants.csv', here), 'utf8').split('\n')
  .filter(l => l.trim() && !l.startsWith('#')).slice(1)
  .map(l => { const [name, a, p] = l.split(','); return { name, amplitude: +a, phase: (+p + (PHASE_FIX[name] || 0)) % 360 }; });
const predictor = createTidePredictor(constants);

export function tidesForYear(year) {
  const DAY = 864e5, days = {};
  const events = predictor.getExtremesPrediction({ start: new Date(Date.UTC(year, 0, 1) - DAY), end: new Date(Date.UTC(year + 1, 0, 1) + DAY) });
  for (const e of events) {
    const iso = new Date(Math.round(e.time.getTime() / 6e4) * 6e4).toISOString(); // to the nearest minute
    if (+iso.slice(0, 4) === year) (days[iso.slice(0, 10)] ||= []).push([iso.slice(11, 16), +(e.level + LEVEL).toFixed(2)]);
  }
  return days;
}

const first = +process.argv[2] || new Date().getUTCFullYear(), last = +process.argv[3] || (process.argv[2] ? first : first + 5);
const out = new URL('../../data/our-tides/', here);
mkdirSync(out, { recursive: true });
for (let y = first; y <= last; y++) {
  const llandudno = tidesForYear(y), all = Object.entries(llandudno).flatMap(([d, ev]) => ev.map(([t, h]) => [Date.parse(`${d}T${t}Z`), h]));
  const gaps = all.slice(1).map(([t], i) => (t - all[i][0]) / 36e5);
  const turns = all.slice(1, -1).every(([, h], i) => (h - all[i][1]) * (h - all[i + 2][1]) > 0); // always high, low, high, low
  if (all.length < 1400 || all.length > 1420 || Math.min(...gaps) < 4.5 || Math.max(...gaps) > 8 || !turns) throw new Error(`${y}: the tides do not look right, nothing written`);
  writeFileSync(new URL(`${y}.json`, out), JSON.stringify({ source: 'Calculated from TICON-4 tidal constants', level: LEVEL, llandudno }) + '\n');
  console.log(`${y}: ${all.length} high and low waters, ${Math.min(...all.map(e => e[1]))} to ${Math.max(...all.map(e => e[1]))} m, ${Math.min(...gaps).toFixed(1)} to ${Math.max(...gaps).toFixed(1)} h apart`);
}
