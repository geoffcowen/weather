"""Download the wind forecast for Llandudno and write data/wind.json.

Main source: Open-Meteo (knots, real gusts, and its own past hours). If that fails, the
last Open-Meteo forecast is kept (file left unchanged) until it is about 6 hours old,
because switching source makes the figures jump. After that it falls back to the MET Norway Locationforecast (m/s converted to knots; it gives no
gusts here, so gusts are estimated as 1.6 x mean speed, and the past hours are kept
from the previous data/wind.json). Either way the file holds up to 24 past hours, so
the page's leftover-sea estimate keeps working, then up to 72 forecast hours, in UK
local time. "source" records which feed was used. Exits 1 (changing nothing) if both fail.
"""
import json, sys, time, urllib.error, urllib.request, gzip
from datetime import datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(__file__).resolve().parent.parent / "data" / "wind.json"
OM_URL = ("https://api.open-meteo.com/v1/forecast?latitude=53.325&longitude=-3.83"
          "&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,temperature_2m"
          "&wind_speed_unit=kn&timezone=UTC&forecast_days=4&past_days=1")
MET_URL = "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=53.33&lon=-3.83"
# MET Norway terms require an identifying User-Agent. Never put a personal name or email here.
UA = "llandudno-tide-page/1.0 (+https://github.com/geoffcowen/weather)"
L = ZoneInfo("Europe/London")
KN = 1.943844
# Refreshes run every 3 h, so this keeps the forecast through one failed refresh and switches
# at the second, when it is 6 h old. Half an hour under 6 h so a slightly early run still switches.
HOLD = timedelta(hours=5, minutes=30)


def download(url):
    last = None
    for attempt in range(3):
        if attempt:
            time.sleep(20)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            return json.loads(raw)
        except urllib.error.HTTPError as ex:
            # The body says why, e.g. which Open-Meteo rate limit was hit (HTTP 429)
            body = ex.read()
            if ex.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            last = "HTTP %d %s" % (ex.code, body[:300].decode("utf-8", "replace"))
        except Exception as ex:
            last = ex
        print(f"attempt {attempt + 1} failed: {last}", file=sys.stderr)
    raise RuntimeError(last)


def check(rows, hour):
    """Rows are (UTC time, speed kn, gust kn, direction, temp C). Need the current hour and a day ahead."""
    ahead = [r for r in rows if r[0] >= hour]
    if len(ahead) < 24 or ahead[0][0] > hour + timedelta(hours=1):
        raise ValueError("too few forecast hours: %d" % len(ahead))
    return rows


def open_meteo(hour):
    d = download(OM_URL)
    if d["hourly_units"]["wind_speed_10m"] != "kn" or d["hourly_units"]["wind_gusts_10m"] != "kn":
        raise ValueError("unexpected units: %s" % d["hourly_units"])
    h = d["hourly"]
    rows = []
    for t, s, g, dr, c in zip(h["time"], h["wind_speed_10m"], h["wind_gusts_10m"],
                              h["wind_direction_10m"], h["temperature_2m"]):
        t = datetime.fromisoformat(t).replace(tzinfo=timezone.utc)
        if t < hour - timedelta(hours=24):
            continue
        if t >= hour + timedelta(hours=72) or None in (s, g, dr, c):
            break
        rows.append((t, round(s, 1), round(max(g, s), 1), round(dr) % 360, round(c, 1)))
    return check(rows, hour)


def met_norway(hour):
    d = download(MET_URL)
    u = d["properties"]["meta"]["units"]
    if u.get("wind_speed") != "m/s":
        raise ValueError("unexpected units: %s" % u)
    new, prev = [], None
    for e in d["properties"]["timeseries"]:
        t = datetime.fromisoformat(e["time"].replace("Z", "+00:00"))
        if prev and t - prev > timedelta(hours=1):
            break
        if len(new) >= 72:
            break
        prev = t
        x = e["data"]["instant"]["details"]
        s = x["wind_speed"] * KN
        g = x.get("wind_speed_of_gust")
        g = s * 1.6 if g is None else g * KN
        new.append((t, round(s, 1), round(max(g, s), 1), round(x["wind_from_direction"]) % 360, round(x["air_temperature"], 1)))
    check(new, hour)
    return past_hours(new[0][0]) + new


def past_hours(first):
    """Up to 24 hours before `first` from the previous data/wind.json."""
    old = []
    try:
        o = json.loads(OUT.read_text())["wind"]
        cut = first - timedelta(hours=24)
        for i, s in enumerate(o["t"]):
            t = datetime.fromisoformat(s).replace(tzinfo=L).astimezone(timezone.utc)
            if cut <= t < first:
                old.append((t, o["s"][i], o["g"][i], o["d"][i], o["c"][i]))
    except Exception as ex:
        print("no history kept:", ex, file=sys.stderr)
    return old


def held_age(now):
    """Age of the stored forecast if it is from Open-Meteo and recent enough to keep, else None."""
    try:
        d = json.loads(OUT.read_text())
        age = now - datetime.fromisoformat(d["updated"].replace("Z", "+00:00"))
        return age if d["source"] == "Open-Meteo" and age < HOLD else None
    except Exception as ex:
        print("stored forecast not usable:", repr(ex), file=sys.stderr)
        return None


def main():
    now = datetime.now(timezone.utc)
    hour = now.replace(minute=0, second=0, microsecond=0)
    for source, fetch in (("Open-Meteo", open_meteo), ("MET Norway", met_norway)):
        try:
            rows = fetch(hour)
            break
        except Exception as ex:
            print(f"{source} failed: {ex!r}", file=sys.stderr)
        if source == "Open-Meteo" and (age := held_age(now)) is not None:
            print(f"source kept: last Open-Meteo forecast is {age.total_seconds() / 3600:.1f} h old, file unchanged")
            return
    else:
        print("REFRESH FAILED: no source available", file=sys.stderr)
        sys.exit(1)
    W = {
        "t": [r[0].astimezone(L).strftime("%Y-%m-%dT%H:%M") for r in rows],
        "s": [r[1] for r in rows],
        "g": [r[2] for r in rows],
        "d": [r[3] for r in rows],
        "c": [r[4] for r in rows],
    }
    out = {"updated": now.strftime("%Y-%m-%dT%H:%M:00Z"), "source": source, "wind": W}
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    past = sum(r[0] < hour for r in rows)
    print(f"source {source}: {past} past hours, {len(rows) - past} forecast hours; covers {W['t'][0]} to {W['t'][-1]} UK time")


if __name__ == "__main__":
    main()
