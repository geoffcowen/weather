"""Download Admiralty EasyTide predictions and write data/tides.json.

Stations: Liverpool Gladstone Dock (0451, reference times for Les' Conwy tides) and
Conwy (0471A, heights for Les' Conwy tides). Llandudno is not downloaded: the page
calculates its own (scripts/our-tides).
Times are stored exactly as EasyTide gives them: GMT all year, never British Summer
Time. The page converts them to UK local time.
If a station fails, its previous data is kept. Exits 1 only if all fail.
"""
import json, sys, time, urllib.request
from datetime import datetime, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "tides.json"
URL = "https://easytide.admiralty.co.uk/Home/GetPredictionData?stationId={}"
UA = "llandudno-tide-page/1.0 (+https://github.com/geoffcowen/weather)"
STATIONS = {"liverpool": "0451", "conwy": "0471A"}


def fetch(sid):
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(URL.format(sid), headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                d = json.load(r)
            ev = d["tidalEventList"]
            out = {}
            for e in sorted(ev, key=lambda e: e["dateTime"]):
                dt = e["dateTime"]
                out.setdefault(dt[:10], []).append([dt[11:16], round(float(e["height"]), 2)])
            if not out:
                raise ValueError("empty tidalEventList")
            return out
        except Exception as ex:  # retry on any network/parse problem
            last = ex
            time.sleep(20)
    raise RuntimeError(f"station {sid}: {last}")


def main():
    try:
        old = json.loads(OUT.read_text())
    except Exception:
        old = {}
    new = {k: old[k] for k in STATIONS if k in old}
    ok, failed = [], []
    for name, sid in STATIONS.items():
        try:
            new[name] = fetch(sid)
            ok.append(name)
        except Exception as ex:
            failed.append(f"{name}: {ex}")
    if not ok:
        print("REFRESH FAILED:", "; ".join(failed), file=sys.stderr)
        sys.exit(1)
    new["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:00Z")
    new["failed"] = [f.split(":")[0] for f in failed]
    OUT.write_text(json.dumps(new, separators=(",", ":")) + "\n")
    for name in ok:
        ks = sorted(new[name])
        print(f"{name}: {ks[0]} to {ks[-1]}")
    if failed:
        print("Some stations failed (old data kept):", "; ".join(failed), file=sys.stderr)


if __name__ == "__main__":
    main()
