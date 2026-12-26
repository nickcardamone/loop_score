#!/usr/bin/env python3
"""Adds a Loop Score to the description of new Strava runs, only when the run contains a loop.

  connect     link your Strava account (once)
  preview     show what would be written on recent runs; changes nothing
  run         check for new runs and write scores (this is what the schedule calls)
  start/stop  turn the every-15-minutes schedule on or off (Mac)
  status      show the last few things it did
"""
import argparse
import fcntl
import getpass
import http.server
import json
import os
import plistlib
import secrets
import subprocess
import sys
import time
import urllib.parse
import webbrowser
from datetime import datetime
from pathlib import Path

import requests

from loop_score import decode_polyline, score_route

HERE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("LOOP_SCORE_HOME", Path.home() / "Library/Application Support/LoopScore"))
AUTH, STATE, LOG = DATA / "auth.json", DATA / "state.json", DATA / "log.txt"
LABEL = "com.loopscore.strava"
PLIST = Path.home() / f"Library/LaunchAgents/{LABEL}.plist"
PORT = 8722
MARK = "Loop Score"
CFG = json.loads((HERE / "settings.json").read_text())
SITE = os.environ.get("LOOP_SCORE_SITE", "https://www.strava.com")
API = os.environ.get("LOOP_SCORE_API", CFG["api_base"])


def save(path, obj):
    """Write privately and atomically, so a crash can't lose the login."""
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=1)
    os.replace(tmp, path)


def log(msg):
    line = f"{datetime.now():%Y-%m-%d %H:%M}  {msg}"
    print(line)
    DATA.mkdir(parents=True, exist_ok=True)
    old = LOG.read_text().splitlines()[-499:] if LOG.exists() else []
    LOG.write_text("\n".join(old + [line]) + "\n")


def token_request(**form):
    r = requests.post(f"{SITE}/oauth/token", data=form, timeout=30)
    if r.status_code in (400, 401):
        sys.exit("Strava rejected the login. Run: connect")
    r.raise_for_status()
    return r.json()


def access_token():
    if not AUTH.exists():
        sys.exit("Not connected to Strava yet. Run: connect")
    a = json.loads(AUTH.read_text())
    if a["expires_at"] < time.time() + 300:
        t = token_request(client_id=a["client_id"], client_secret=a["client_secret"],
                          grant_type="refresh_token", refresh_token=a["refresh_token"])
        a.update({k: t[k] for k in ("access_token", "refresh_token", "expires_at")})
        save(AUTH, a)       # Strava may replace the refresh token; the old one stops working at once
    return a["access_token"]


def api(method, path, **kw):
    r = requests.request(method, API + path, headers={"Authorization": "Bearer " + access_token()}, timeout=30, **kw)
    if r.status_code == 429:
        log("Strava's rate limit was reached; will try again next time")
        sys.exit(0)
    if r.status_code in (401, 403):
        log(f"Strava refused access ({r.status_code}). Check your subscription, or run: connect")
        sys.exit(1)
    r.raise_for_status()
    return r.json()


def connect(_):
    print("1. Open https://www.strava.com/settings/api and create an app.\n"
          "   Any name works. Set 'Authorization Callback Domain' to: localhost\n"
          "2. Paste its two values here. They are stored only on this computer.\n")
    cid = input("Client ID: ").strip()
    secret = getpass.getpass("Client Secret (hidden as you paste): ").strip()
    nonce, got = secrets.token_urlsafe(16), {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(self.path).query))
            ok = q.get("state") == nonce
            if ok:
                got.update(q)
            self.send_response(200 if ok else 400)
            self.end_headers()
            self.wfile.write(b"Done. You can close this tab." if ok else b"Unexpected request.")

        def log_message(self, *a):
            pass

    url = f"{SITE}/oauth/authorize?" + urllib.parse.urlencode(dict(
        client_id=cid, redirect_uri=f"http://localhost:{PORT}/", response_type="code",
        approval_prompt="auto", scope="activity:read_all,activity:write", state=nonce))
    with http.server.HTTPServer(("127.0.0.1", PORT), Handler) as srv:
        print("\nOpening Strava so you can approve access. If nothing opens, visit:\n" + url)
        webbrowser.open(url)
        while not got:
            srv.handle_request()
    if "code" not in got:
        sys.exit("Access was not approved, so nothing was saved.")
    if "activity:write" not in got.get("scope", "") or "activity:read" not in got.get("scope", ""):
        sys.exit("Both boxes about activities need to stay checked. Run connect again.")
    t = token_request(client_id=cid, client_secret=secret, code=got["code"], grant_type="authorization_code")
    save(AUTH, dict(client_id=cid, client_secret=secret, **{k: t[k] for k in ("access_token", "refresh_token", "expires_at")}))
    if not STATE.exists():      # only runs from now on
        save(STATE, dict(since=int(time.time()), done={}))
    print("Connected.")


def eligible(a):
    return a.get("sport_type") in CFG["sports"] and not a.get("trainer") and not a.get("manual")


def grade(a):
    m = a.get("map") or {}
    line = m.get("polyline") or m.get("summary_polyline")
    if not line:
        return None
    return score_route(decode_polyline(line), CFG["weights"], CFG["detect"])


def text(r):
    return " · ".join([f"{MARK} {round(r.score)}/100"] + r.badges[:CFG["max_badges"]])


def preview(args):
    n = 0
    for a in api("GET", "/athlete/activities", params=dict(per_page=min(200, args.count))):
        if not eligible(a):
            continue
        r, n = grade(a), n + 1
        out = "no map" if r is None else text(r) if r.is_loop else f"(nothing: {r.why})"
        print(f"{a['start_date_local'][:10]}  {a['name'][:34]:34}  {out}")
    print(f"\n{n} runs checked. Nothing was changed.")


def run(_):
    if not STATE.exists():
        sys.exit("Not connected to Strava yet. Run: connect")
    with open(DATA / "lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        st = json.loads(STATE.read_text())
        now = time.time()
        after = int(max(st["since"], now - CFG["look_back_days"] * 86400))
        page = 1
        while True:
            batch = api("GET", "/athlete/activities", params=dict(after=after, per_page=100, page=page))
            for a in batch:
                key = str(a["id"])
                if key in st["done"] or not eligible(a):
                    continue
                full = api("GET", f"/activities/{a['id']}")      # fresh copy, so nothing you typed is lost
                r = grade(full)
                if r is None:
                    result = "no map"
                elif not r.is_loop:
                    result = f"no loop ({r.why})"
                elif MARK in (full.get("description") or ""):
                    result = "already had a score"
                else:
                    old = (full.get("description") or "").rstrip()
                    api("PUT", f"/activities/{a['id']}", json=dict(description=(old + "\n\n" if old else "") + text(r)))
                    result = "wrote: " + text(r)
                st["done"][key] = int(now)
                save(STATE, st)
                log(f"{a['name'][:40]}: {result}")
            if len(batch) < 100:
                break
            page += 1
        st["done"] = {k: v for k, v in st["done"].items() if v > now - 90 * 86400}
        save(STATE, st)


def start(_):
    if sys.platform != "darwin":
        sys.exit("The built-in schedule is for Macs. Elsewhere, call 'run' from cron.")
    if not AUTH.exists():
        sys.exit("Not connected to Strava yet. Run: connect")
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_bytes(plistlib.dumps(dict(
        Label=LABEL, ProgramArguments=[sys.executable, str(HERE / "strava_macro.py"), "run"],
        StartInterval=CFG["check_every_minutes"] * 60, RunAtLoad=True, ProcessType="Background",
        StandardErrorPath=str(DATA / "errors.txt"), StandardOutPath="/dev/null")))
    dom = f"gui/{os.getuid()}"
    subprocess.run(["launchctl", "bootout", f"{dom}/{LABEL}"], capture_output=True)
    subprocess.run(["launchctl", "bootstrap", dom, str(PLIST)], check=True)
    print(f"On. New runs are checked every {CFG['check_every_minutes']} minutes while this Mac is awake.")


def stop(_):
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}"], capture_output=True)
    PLIST.unlink(missing_ok=True)
    print("Off. Scores already written stay on Strava.")


def status(_):
    print("Schedule:", "on" if PLIST.exists() else "off")
    print("\n".join(LOG.read_text().splitlines()[-10:]) if LOG.exists() else "No runs checked yet.")
    err = DATA / "errors.txt"
    if err.exists() and err.stat().st_size:
        print("\nLast error:", err.read_text().strip().splitlines()[-1])


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["connect", "preview", "run", "start", "stop", "status"])
    p.add_argument("--count", type=int, default=30, help="how many recent activities to preview")
    args = p.parse_args()
    try:
        globals()[args.command](args)
    except requests.RequestException as e:
        log(f"Could not reach Strava ({type(e).__name__}); will try again next time")
        sys.exit(1)
