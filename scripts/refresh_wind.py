"""Download the MET Norway Locationforecast for Llandudno and write data/wind.json.

Converts m/s to knots and UTC to UK local time, keeps the hourly part (up to 72 h)
plus up to 24 past hours from the previous data/wind.json, so the page's
leftover-sea estimate keeps working. MET Norway gives no gusts here, so gusts are
estimated as 1.6 x mean speed. Exits 1 (changing nothing) if the download fails.
"""
import json, sys, time, urllib.request, gzip
from datetime import datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(__file__).resolve().parent.parent / "data" / "wind.json"
URL = "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=53.33&lon=-3.83"
# MET Norway terms require an identifying User-Agent. Never put a personal name or email here.
UA = "llandudno-tide-page/1.0 (+https://github.com/geoffcowen/weather)"
L = ZoneInfo("Europe/London")
KN = 1.943844


def download():
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(URL, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            d = json.loads(raw)
            d["properties"]["timeseries"]
            return d
        except Exception as ex:
            last = ex
            time.sleep(20)
    raise RuntimeError(last)


def main():
    try:
        d = download()
    except Exception as ex:
        print("REFRESH FAILED:", ex, file=sys.stderr)
        sys.exit(1)
    ts = d["properties"]["timeseries"]
    u = d["properties"]["meta"]["units"]
    assert u.get("wind_speed") == "m/s", u
    new, prev, estg = [], None, 0
    for e in ts:
        t = datetime.fromisoformat(e["time"].replace("Z", "+00:00"))
        if prev and t - prev > timedelta(hours=1):
            break
        if len(new) >= 72:
            break
        prev = t
        x = e["data"]["instant"]["details"]
        s = x["wind_speed"] * KN
        g = x.get("wind_speed_of_gust")
        if g is None:
            g = s * 1.6
            estg += 1
        else:
            g = g * KN
        new.append((t, round(s, 1), round(max(g, s), 1), round(x["wind_from_direction"]) % 360, round(x["air_temperature"], 1)))
    assert len(new) >= 24, "too few hourly entries: %d" % len(new)
    old = []
    try:
        o = json.loads(OUT.read_text())["wind"]
        first = new[0][0]
        cut = first - timedelta(hours=24)
        for i, s in enumerate(o["t"]):
            t = datetime.fromisoformat(s).replace(tzinfo=L).astimezone(timezone.utc)
            if cut <= t < first:
                old.append((t, o["s"][i], o["g"][i], o["d"][i], o["c"][i]))
    except Exception as ex:
        print("no history kept:", ex, file=sys.stderr)
    rows = old + new
    W = {
        "t": [r[0].astimezone(L).strftime("%Y-%m-%dT%H:%M") for r in rows],
        "s": [r[1] for r in rows],
        "g": [r[2] for r in rows],
        "d": [r[3] for r in rows],
        "c": [r[4] for r in rows],
    }
    out = {"updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:00Z"), "wind": W}
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"kept {len(old)} past hours, {len(new)} met.no hours, gusts estimated for {estg}; covers {W['t'][0]} to {W['t'][-1]} UK time")


if __name__ == "__main__":
    main()
