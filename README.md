# BH Weather

Tides, wind (knots and mph), estimated sea state and moon for Llandudno, served by GitHub Pages.

**Not for navigation or any sea-going decision. Use RNLI-approved tools.**

- `index.html` – the page. It loads its data from `data/`.
- `data/our-tides/<year>.json` – our own Llandudno high and low waters, which the page shows. There is no back-up source: if they are missing, damaged or run out, the page shows a red warning instead of tides. Calculated by `scripts/our-tides/make_tides.mjs` from the constants in `scripts/our-tides/constants.csv` (TICON-4, Hart-Davis, Dettmering and Seitz 2025, https://doi.org/10.17882/109129, CC BY 4.0, adapted) with the MIT-licensed `@neaps/tide-predictor`. GMT all year. This year and the next five are kept; `.github/workflows/make-our-tides.yml` adds a year each December, or when run by hand.
- `data/tides.json` – Admiralty EasyTide predictions for Liverpool Gladstone Dock (0451) and Conwy (0471A), used only for Les's Conwy tides. Admiralty tides for Llandudno are not downloaded, kept here or used by the page. Dates and times in this file are GMT all year; the page converts them to UK local time. Refreshed daily at about 03:07 UTC by `.github/workflows/refresh-tides.yml`.
- `data/wind.json` – wind, gusts and air temperature from Open-Meteo (CC BY 4.0), plus the previous 24 hours. If Open-Meteo fails, the last Open-Meteo forecast is kept until it is about 6 hours old, then MET Norway Locationforecast (CC BY 4.0, gusts estimated as 1.6 x wind speed) is used; `source` says which was used. Refreshed every 3 hours by `.github/workflows/refresh-wind.yml`.
- `data/marine.json` – open-water waves, including swell, and wind from Open-Meteo (CC BY 4.0) for a point about 7 nautical miles north of the Great Orme, written by `scripts/refresh_marine.py` in the same job as the wind. If it cannot be refreshed the page shows a dash once it is 7 hours old.
- `.github/workflows/aprs-test.yml` – a one-off, run-by-hand test that listens for the Llandudno RNLI Davis station (CWOP FW4340) on APRS-IS. It writes nothing.

The refresh scripts only ever change the files in `data/`. To run one now: Actions tab → pick the workflow → Run workflow.


`tests/clock-change.cjs` checks the page's times either side of the March and October clock changes, using made-up data. It is run by hand: `node tests/clock-change.cjs`.

`tests/tide-warning.cjs` checks that the page warns, and shows no tides, when our own tide files are missing, damaged or run out: `node tests/tide-warning.cjs`.

`tests/our-tides.mjs` compares our own tides with other Llandudno tide figures you give it, in the same layout: `node tests/our-tides.mjs <file.json>`. Keep any Admiralty figures out of this repository.

`worker/fw4340-worker.js` is the Cloudflare Worker, pasted into Cloudflare by hand. `tests/worker.cjs` checks it with made-up answers: `node tests/worker.cjs`. Add the path of an older copy to check that the timers, the tide page reading and the Shoot Weather alerts still behave the same.
