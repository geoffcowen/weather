"""Download the open-water sea forecast and write data/marine.json.

Source: Open-Meteo, waves (including swell) from its Marine API and the wind at the same place from its
forecast API, for a point about 7 nautical miles north of the Great Orme. Times are UTC. If the waves cannot
be downloaded the file is left unchanged: the page shows a dash once it is 7 hours old. If only the wind
fails, the waves are still written and the page leaves out the Beaufort number. Run by the "Refresh wind" job.
"""
import json, sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from refresh_wind import download

OUT = Path(__file__).resolve().parent.parent / "data" / "marine.json"
AT = "latitude=53.45&longitude=-3.87&timezone=UTC&past_hours=2&forecast_hours=48"
WAVE_URL = "https://marine-api.open-meteo.com/v1/marine?" + AT + "&hourly=wave_height,swell_wave_height"
WIND_URL = "https://api.open-meteo.com/v1/forecast?" + AT + "&hourly=wind_speed_10m&wind_speed_unit=kn&cell_selection=sea"


def build(waves, wind, now):
    if waves["hourly_units"]["wave_height"] != "m":
        raise ValueError("unexpected units: %s" % waves["hourly_units"])
    h = waves["hourly"]
    kn = {}
    if wind and wind["hourly_units"]["wind_speed_10m"] == "kn":
        kn = dict(zip(wind["hourly"]["time"], wind["hourly"]["wind_speed_10m"]))
    rows = []
    for t, wh, sw in zip(h["time"], h["wave_height"], h["swell_wave_height"]):
        if wh is None:
            break
        rows.append((t + "Z", round(wh, 2), None if sw is None else round(sw, 2), None if kn.get(t) is None else round(kn[t], 1)))
    ahead = [r for r in rows if datetime.fromisoformat(r[0].replace("Z", "+00:00")) > now]
    if len(ahead) < 12:
        raise ValueError("too few forecast hours: %d" % len(ahead))
    t, wh, sw, w = map(list, zip(*rows))
    return {"updated": now.strftime("%Y-%m-%dT%H:%M:00Z"), "source": "Open-Meteo", "t": t, "h": wh, "swell": sw, "wind": w}


def main():
    now = datetime.now(timezone.utc)
    try:
        waves = download(WAVE_URL)
        try:
            wind = download(WIND_URL)
        except Exception as ex:
            print("open-water wind failed, waves kept:", repr(ex), file=sys.stderr)
            wind = None
        out = build(waves, wind, now)
    except Exception as ex:
        print("MARINE REFRESH FAILED, file unchanged:", repr(ex), file=sys.stderr)
        sys.exit(1)
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print("wrote", len(out["t"]), "hours")


if __name__ == "__main__":
    main()
