// Compares our own calculated Llandudno tides with the Admiralty ones in the files you give it, which are not kept in this repository.
// Run by hand: node tests/our-tides.mjs <file.json> [more files]   Each file: {"updated": ..., "llandudno": {date: [[time GMT, height], ...]}}
//   Fails if any tide is more than 15 min or 0.15 m out.
import { readFileSync } from 'node:fs';
const read = f => JSON.parse(readFileSync(f, 'utf8')), root = new URL('../', import.meta.url);
const list = days => Object.keys(days).sort().flatMap(d => days[d].map(([t, h]) => ({ t: Date.parse(`${d}T${t}Z`), h })));
const mark = E => E.map((e, i) => ({ ...e, hw: e.h > (E[i + 1] || E[i - 1]).h }));
const files = process.argv.slice(2);
if (!files.length) { console.error('Give at least one file of Admiralty tides to compare with.'); process.exit(2); }
const adm = mark(list(Object.assign({}, ...files.map(read).sort((a, b) => a.updated < b.updated ? -1 : 1).map(f => f.llandudno))));
const years = [...new Set(adm.map(e => new Date(e.t).getUTCFullYear()))];
const ours = mark(years.flatMap(y => list(read(new URL(`data/our-tides/${y}.json`, root)).llandudno)));
let bad = 0;
const rows = adm.map(a => {
  const m = ours.filter(o => o.hw === a.hw && Math.abs(o.t - a.t) < 3 * 36e5);
  if (m.length !== 1) { bad++; console.log('NO MATCH', new Date(a.t).toISOString()); return null; }
  const min = (m[0].t - a.t) / 6e4, cm = Math.round((m[0].h - a.h) * 100), wrong = Math.abs(min) > 15 || Math.abs(cm) > 15;
  if (wrong) bad++;
  console.log(`${wrong ? 'WRONG' : 'ok   '} ${new Date(a.t).toISOString().slice(0, 16).replace('T', ' ')} GMT ${a.hw ? 'HW' : 'LW'} Admiralty ${a.h.toFixed(2)} m, ours ${m[0].h.toFixed(2)} m: ${min} min, ${cm} cm`);
  return { hw: a.hw, min, cm };
}).filter(Boolean);
const mean = a => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1), worst = a => Math.max(...a.map(Math.abs));
for (const [name, q] of [['High waters', rows.filter(r => r.hw)], ['Low waters', rows.filter(r => !r.hw)]])
  console.log(`${name}: ${q.length}, within 5 min ${q.filter(r => Math.abs(r.min) <= 5).length}, worst ${worst(q.map(r => r.min))} min, average ${mean(q.map(r => r.min))} min; within 10 cm ${q.filter(r => Math.abs(r.cm) <= 10).length}, worst ${worst(q.map(r => r.cm))} cm, average ${mean(q.map(r => r.cm))} cm`);
process.exit(bad ? 1 : 0);
