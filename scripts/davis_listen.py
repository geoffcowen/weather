"""Listen on APRS-IS for the Llandudno RNLI Davis station (CWOP FW4340) and keep a 2-hour log.

Receive-only (unverified login, passcode -1): no account or key is needed, and nothing
is ever sent to the network except the login line. Each run listens for up to LISTEN
seconds, adds every wind report heard to data/davis.json and drops readings more than
2 hours older than the newest one (the newest reading is always kept, so the page can
show when the station was last heard). The file only changes when a new reading arrives.

Wind values in APRS weather reports are in mph: ddd/sss = direction/sustained speed,
gGGG = peak gust in the last 5 minutes.
"""
import json, re, socket, sys, time
from datetime import datetime, timezone, timedelta
from pathlib import Path

CALL = "FW4340"
LISTEN = int(sys.argv[1]) if len(sys.argv) > 1 else 780
KEEP = timedelta(hours=2)
OUT = Path(__file__).resolve().parent.parent / "data" / "davis.json"
# aprsc refuses N0CALL; any made-up name with passcode -1 is a read-only login.
LOGIN = f"user LLDTIDE pass -1 vers llandudno-tide-page 1.0 filter b/{CALL}\r\n"
# Only the CWOP servers reliably carry FW4340 (tested 21 Dec 2026: core APRS-IS servers heard nothing in 40 min).
SERVERS = [("cwop.aprs.net", 14580), ("rotate.aprs2.net", 14580)]
WX = re.compile(r"(?:_(\d{3}|\.{3}| {3})/(\d{3}|\.{3}| {3})|c(\d{3}|\.{3}| {3})s(\d{3}|\.{3}| {3}))g(\d{3}|\.{3}| {3})")


def num(x):
    return int(x) if x and x.strip().isdigit() else None


def parse(line):
    if not line.startswith(CALL + ">") or ":" not in line:
        return None
    m = WX.search(line.split(":", 1)[1])
    if not m:
        return None
    d = num(m.group(1) or m.group(3))
    s = num(m.group(2) or m.group(4))
    g = num(m.group(5))
    if s is None:
        return None
    t = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return [t, d, s, g if g is not None else s]


def listen(seconds):
    got, end = [], time.time() + seconds
    for host, port in SERVERS:
        if time.time() >= end:
            break
        try:
            s = socket.create_connection((host, port), timeout=30)
            s.settimeout(60)
            f = s.makefile("rwb", buffering=0)
            f.readline()
            f.write(LOGIN.encode())
            ok = False
            while time.time() < end:
                try:
                    raw = f.readline()
                except socket.timeout:
                    continue
                if not raw:
                    print(f"{host}: connection closed", flush=True)
                    break
                line = raw.decode(errors="replace").strip()
                if line.startswith("#"):
                    if "logresp" in line:
                        ok = True
                        print(f"{host}: {line}", flush=True)
                    elif "not allowed" in line or "invalid" in line.lower():
                        print(f"{host}: {line}", flush=True)
                    continue
                r = parse(line)
                print("heard:", line, "->", r, flush=True)
                if r:
                    got.append(r)
            s.close()
            if ok and time.time() >= end:
                break
        except Exception as ex:
            print(f"{host}: {ex}", flush=True)
    return got


def main():
    try:
        data = json.loads(OUT.read_text())
    except Exception:
        data = {"station": CALL, "readings": []}
    new = listen(LISTEN)
    if not new:
        print("No new readings heard; data/davis.json unchanged.")
        return
    rows = sorted({r[0]: r for r in data.get("readings", []) + new}.values())
    newest = datetime.fromisoformat(rows[-1][0].replace("Z", "+00:00"))
    rows = [r for r in rows if datetime.fromisoformat(r[0].replace("Z", "+00:00")) >= newest - KEEP]
    data = {"station": CALL, "units": "mph", "fields": ["time_utc", "dir_from_deg", "speed", "gust"], "readings": rows}
    OUT.write_text(json.dumps(data, separators=(",", ":")) + "\n")
    print(f"Added {len(new)} reading(s); log now holds {len(rows)} covering {rows[0][0]} to {rows[-1][0]}")


if __name__ == "__main__":
    main()
