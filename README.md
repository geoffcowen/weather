# Llandudno tide times

Tides, wind (knots and mph), estimated sea state and moon for Llandudno, served by GitHub Pages.

**Not for navigation or any sea-going decision. Use RNLI-approved tools.**

- `index.html` – the page. It loads its data from `data/`.
- `data/tides.json` – Admiralty EasyTide predictions for Llandudno (0471), Liverpool Gladstone Dock (0451) and Conwy (0471A). Dates and times in this file are GMT all year; the page converts them to UK local time. Refreshed daily at about 03:07 UTC by `.github/workflows/refresh-tides.yml`.
- `data/wind.json` – wind, gusts and air temperature from Open-Meteo (CC BY 4.0), plus the previous 24 hours. If Open-Meteo fails, the last Open-Meteo forecast is kept until it is about 6 hours old, then MET Norway Locationforecast (CC BY 4.0, gusts estimated as 1.6 x wind speed) is used; `source` says which was used. Refreshed every 3 hours by `.github/workflows/refresh-wind.yml`.
- `.github/workflows/aprs-test.yml` – a one-off, run-by-hand test that listens for the Llandudno RNLI Davis station (CWOP FW4340) on APRS-IS. It writes nothing.

The refresh scripts only ever change the files in `data/`. To run one now: Actions tab → pick the workflow → Run workflow.


`tests/clock-change.cjs` checks the page's times either side of the March and October clock changes, using made-up data. It is run by hand: `node tests/clock-change.cjs`.

`worker/fw4340-worker.js` is the Cloudflare Worker, pasted into Cloudflare by hand. `tests/worker.cjs` checks it with made-up answers: `node tests/worker.cjs`. Add the path of an older copy to check that the timers, the tide page reading and the Shoot Weather alerts still behave the same.
