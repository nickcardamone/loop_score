"""Runs the macro against a pretend Strava. No real account is touched.  python test_macro.py"""
import http.server, json, math, os, subprocess, sys, tempfile, threading, time, urllib.parse
from pathlib import Path

def encode(pts):
    out, prev = "", (0, 0)
    for p in pts:
        cur = tuple(round(v * 1e5) for v in p)
        for a, b in zip(cur, prev):
            v = (a - b) << 1
            v = ~v if a < b else v
            while v >= 32:
                out += chr((32 | v & 31) + 63); v >>= 5
            out += chr(v + 63)
        prev = cur
    return out

def oval(a, b, laps=1):
    return [(40 + b * math.sin(t) / 111320, -75 + a * math.cos(t) / 85275) for t in [i * 2 * math.pi / 200 for i in range(200 * laps + 1)]]

now, line = int(time.time()), [(40 + i * .0004, -75) for i in range(100)]
def act(i, name, pts, desc="", **k):
    return dict(id=i, name=name, sport_type="Run", trainer=False, manual=False, start_date_local="2026-12-25T08:00:00Z",
                start=now + 5, description=desc, map=dict(polyline=encode(pts) if pts else "", summary_polyline=encode(pts) if pts else "")) | k
DB = {a["id"]: a for a in [
    act(1, "Big oval", oval(1900, 1200), "Felt great\nwith Paul"), act(2, "Out and back", line + line[::-1]),
    act(3, "Track", oval(84, 37, 10)), act(4, "Treadmill", [], trainer=True), act(5, "Bike loop", oval(1900, 1200), sport_type="Ride"),
    act(6, "Old loop", oval(1900, 1200), start=now - 9999), act(7, "No description", oval(1900, 1200), None), act(8, "No GPS", [])]}
puts, refreshes, valid = [], [], {"r0"}

class Fake(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, o, code=200):
        self.send_response(code); self.end_headers(); self.wfile.write(json.dumps(o).encode())
    def body(self): return self.rfile.read(int(self.headers["Content-Length"])).decode()
    def do_POST(self):
        f = dict(urllib.parse.parse_qsl(self.body()))
        if f["refresh_token"] not in valid: return self.send({}, 400)
        valid.clear(); new = f"r{len(refreshes) + 1}"; valid.add(new); refreshes.append(new)       # rotates every time
        self.send(dict(access_token="ok", refresh_token=new, expires_at=now + (100 if len(refreshes) < 2 else 20000)))
    def do_GET(self):
        assert self.headers["Authorization"] == "Bearer ok"
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
        if u.path == "/athlete/activities":
            return self.send([{k: v for k, v in a.items() if k != "description"} for a in DB.values() if a["start"] > int(q.get("after", 0))] if q.get("page", "1") == "1" else [])
        self.send(DB[int(u.path.split("/")[-1])])
    def do_PUT(self):
        i = int(self.path.split("/")[-1]); d = json.loads(self.body()); puts.append((i, d)); DB[i].update(d); self.send(DB[i])

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake); threading.Thread(target=srv.serve_forever, daemon=True).start()
home, url = Path(tempfile.mkdtemp()), f"http://127.0.0.1:{srv.server_port}"
(home / "auth.json").write_text(json.dumps(dict(client_id="1", client_secret="x", access_token="old", refresh_token="r0", expires_at=0)))
(home / "state.json").write_text(json.dumps(dict(since=now, done={})))
def go(cmd):
    r = subprocess.run([sys.executable, str(Path(__file__).with_name("strava_macro.py")), cmd], capture_output=True, text=True,
                       env={**os.environ, "LOOP_SCORE_HOME": str(home), "LOOP_SCORE_SITE": url, "LOOP_SCORE_API": url, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"})
    assert r.returncode == 0, r.stderr + r.stdout
    return r.stdout

print(go("preview")); assert not puts, "preview must not write"
print(go("run"))
assert sorted(i for i, _ in puts) == [1, 7], puts
assert DB[1]["description"].startswith("Felt great\nwith Paul\n\nLoop Score "), DB[1]["description"]
assert DB[7]["description"].startswith("Loop Score ")
assert all(set(d) == {"description"} for _, d in puts)
DB[1]["description"] = "I deleted the score"
go("run"); assert len(puts) == 2, "must not score twice"
assert json.loads((home / "auth.json").read_text())["refresh_token"] == refreshes[-1]
assert oct((home / "auth.json").stat().st_mode)[-3:] == "600"
print("All checks passed;", len(refreshes), "login refreshes handled")
