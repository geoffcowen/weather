"""One-off test: can a GitHub runner hear the Llandudno RNLI Davis (CWOP FW4340) on APRS-IS?

Receive-only login (made-up callsign LLDTIDE; aprsc refuses N0CALL, passcode -1): no account or key. Listens for up
to LISTEN seconds with a server-side filter for FW4340 and prints every line received.
Writes nothing to the repository.
"""
import socket, sys, time

CALL = "FW4340"
LISTEN = int(sys.argv[1]) if len(sys.argv) > 1 else 900
SERVERS = [("rotate.aprs2.net", 14580), ("euro.aprs2.net", 14580), ("cwop.aprs.net", 14580)]


def try_server(host, port, seconds):
    print(f"--- connecting to {host}:{port}", flush=True)
    s = socket.create_connection((host, port), timeout=30)
    s.settimeout(60)
    f = s.makefile("rwb", buffering=0)
    print("server:", f.readline().decode(errors="replace").strip(), flush=True)
    f.write(f"user LLDTIDE pass -1 vers llandudno-tide-page 1.0 filter b/{CALL}\r\n".encode())
    end = time.time() + seconds
    got = 0
    while time.time() < end:
        try:
            line = f.readline()
        except socket.timeout:
            continue
        if not line:
            print("connection closed", flush=True)
            break
        txt = line.decode(errors="replace").strip()
        stamp = time.strftime("%H:%M:%SZ", time.gmtime())
        print(stamp, txt, flush=True)
        if txt.startswith(CALL + ">"):
            got += 1
            if got >= 1:
                break
    s.close()
    return got


total = 0
for host, port in SERVERS:
    try:
        total = try_server(host, port, LISTEN)
        if total:
            break
    except Exception as ex:
        print(f"{host}: {ex}", flush=True)
print(f"RESULT: {total} packet(s) from {CALL}")
sys.exit(0 if total else 1)
