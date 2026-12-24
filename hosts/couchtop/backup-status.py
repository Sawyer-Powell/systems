#!/usr/bin/env python3
"""Tiny read-only dashboard for couchtop's restic B2 backups."""
import html
import json
import os
import shutil
import subprocess
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RESTIC = "/run/current-system/sw/bin/restic-couchtop"
HOST = "0.0.0.0"
PORT = int(os.environ.get("BACKUP_STATUS_PORT", "8791"))
UNITS = {
    "backup": "restic-backups-couchtop",
    "prune": "restic-prune-couchtop",
    "check": "restic-check-couchtop",
}
EXCLUDE_DIRS = {".thumbnails", "cache", "caches", "log", ".Trash-1000"}
CACHE = {}
CACHE_LOCK = threading.Lock()


def run(cmd, timeout=15):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"timeout after {timeout}s"
    except Exception as e:
        return 1, "", str(e)


def cached(key, ttl, fn):
    now = time.time()
    with CACHE_LOCK:
        hit = CACHE.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fn()
    with CACHE_LOCK:
        CACHE[key] = (now, val)
    return val


def fmt_bytes(n):
    try:
        n = float(n)
    except (TypeError, ValueError):
        return "—"
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if abs(n) < 1024 or unit == "TiB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1024
    return str(n)


def service_props(unit):
    props = "ActiveState,SubState,Result,MainPID,ExecMainStatus,ExecMainStartTimestamp,ExecMainExitTimestamp,MemoryCurrent,CPUUsageNSec,IPIngressBytes,IPEgressBytes"
    rc, out, err = run(["systemctl", "show", unit, "-p", props], timeout=5)
    d = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            d[k] = v
    d["_error"] = err.strip() if rc != 0 else ""
    return d


def timer_rows():
    units = [UNITS["backup"] + ".timer", UNITS["prune"] + ".timer", UNITS["check"] + ".timer"]
    rc, out, err = run(
        ["systemctl", "list-timers", "--all", "--no-pager", "--output=json"] + units,
        timeout=5,
    )
    if rc != 0:
        return [], err.strip()
    try:
        data = json.loads(out or "[]")
    except Exception as e:
        return [], str(e)
    rows = []
    for t in data:
        rows.append({
            "unit": t.get("unit", ""),
            "activates": t.get("activates", ""),
            "next": fmt_epoch_usec(t.get("next", 0)),
            "last": fmt_epoch_usec(t.get("last", 0)),
        })
    return rows, ""


def fmt_epoch_usec(v):
    try:
        sec = float(v) / 1_000_000
    except (TypeError, ValueError):
        return "—"
    if sec <= 0:
        return "—"
    return datetime.fromtimestamp(sec).astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")


def snapshots():
    def fetch():
        rc, out, err = run([RESTIC, "snapshots", "--json", "--no-lock"], timeout=15)
        if rc != 0:
            return {"error": (err.strip() or out.strip() or f"exit {rc}")[:500]}
        try:
            data = json.loads(out or "[]")
        except Exception as e:
            return {"error": f"bad json: {e}"}
        return {"snapshots": data}
    return cached("snapshots", 45, fetch)


def total_bytes():
    def calc():
        total = 0
        for root, dirs, files in os.walk("/bigdata/backup"):
            dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS and not d.startswith(".Trash-")]
            for name in files:
                path = os.path.join(root, name)
                try:
                    st = os.lstat(path)
                    if not os.path.islink(path):
                        total += st.st_size
                except OSError:
                    pass
        return total
    return cached("total_bytes", 300, calc)


def proc_io(pid):
    if not pid or pid == "0":
        return {}
    try:
        with open(f"/proc/{pid}/io") as f:
            d = {}
            for line in f:
                k, _, v = line.partition(":")
                d[k.strip()] = int(v.strip())
            return d
    except (OSError, ValueError):
        return {}


def journal_tail(unit, lines=20):
    rc, out, err = run(
        ["journalctl", "-u", unit, "-n", str(lines), "--no-pager", "-o", "short-iso"],
        timeout=5,
    )
    if rc != 0:
        return err.strip() or out.strip()
    return out.strip()


def collect():
    svc = service_props(UNITS["backup"] + ".service")
    prune = service_props(UNITS["prune"] + ".service")
    check = service_props(UNITS["check"] + ".service")
    timers, terr = timer_rows()
    snaps = snapshots()
    pid = svc.get("MainPID", "0")
    io = proc_io(pid)
    total = total_bytes()
    rchar = io.get("rchar", 0)
    pct = min(100.0, rchar * 100.0 / total) if total and rchar else 0.0
    running = svc.get("ActiveState") in ("active", "activating") and pid not in ("", "0", None)
    snap_list = snaps.get("snapshots", [])
    latest = snap_list[-1] if snap_list else None
    if svc.get("Result") in ("exit-code", "signal", "timeout", "watchdog") and not running:
        health, color = "Backup service failed", "red"
    elif running:
        health, color = ("First backup in progress" if not snap_list else "Backup running"), "amber"
    elif snaps.get("error"):
        health, color = "Repository error", "red"
    elif not latest:
        health, color = "No snapshots yet", "amber"
    else:
        health, color = "Healthy", "green"
    return {
        "health": {"label": health, "color": color},
        "running": running,
        "service": svc,
        "prune": prune,
        "check": check,
        "timers": timers,
        "timers_error": terr,
        "snapshots": snaps,
        "latest": latest,
        "total_bytes": total,
        "proc_io": io,
        "progress_pct": round(pct, 1),
        "disk": shutil.disk_usage("/bigdata")._asdict() if os.path.exists("/bigdata") else None,
        "journal": {
            "backup": journal_tail(UNITS["backup"] + ".service", 25),
            "prune": journal_tail(UNITS["prune"] + ".service", 8),
            "check": journal_tail(UNITS["check"] + ".service", 8),
        },
    }


def e(x):
    return html.escape("" if x is None else str(x))


def render(data):
    svc = data["service"]
    io = data["proc_io"]
    latest = data["latest"]
    snap = data["snapshots"]
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'>",
        "<meta http-equiv='refresh' content='15'>",
        "<meta name='viewport' content='width=device-width, initial-scale=1'>",
        "<title>couchtop backups</title><style>",
        "body{font:15px system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#222;background:#fafafa}",
        "h1{margin:0 0 .3rem} h2{font-size:1.05rem;margin:1.5rem 0 .4rem} a{color:#1657b8}",
        ".card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:1rem;margin:.8rem 0}",
        ".badge{display:inline-block;padding:.15rem .5rem;border-radius:99px;font-weight:600}",
        ".green{background:#d9f7e3;color:#116329}.amber{background:#fff2cc;color:#7a5600}.red{background:#ffd9d9;color:#a40000}",
        ".bar{height:14px;background:#e7e7e7;border-radius:7px;overflow:hidden;margin:.5rem 0}",
        ".bar>div{height:100%;background:#4a8fe7}",
        "table{border-collapse:collapse;width:100%;background:#fff}th,td{border:1px solid #e3e3e3;padding:.35rem .5rem;text-align:left;vertical-align:top}",
        "th{background:#f1f1f1;font-weight:600}code,pre{font-family:ui-monospace,monospace}pre{background:#111;color:#eee;padding:.7rem;border-radius:6px;overflow:auto;font-size:12px;line-height:1.35}",
        ".muted{color:#666;font-size:.9rem}.grid{display:grid;grid-template-columns:1fr 1fr;gap:1rem}@media(max-width:700px){.grid{grid-template-columns:1fr}}",
        "</style></head><body>",
        "<h1>couchtop backups</h1>",
        f"<p class='muted'>restic → <code>b2:sawyer-backup:couchtop</code> · refreshed {e(datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z'))} · <a href='/api'>JSON</a></p>",
        f"<div class='card'><span class='badge {e(data['health']['color'])}'>{e(data['health']['label'])}</span> ",
    ]
    if data["running"]:
        parts.append(
            f"<p><strong>Backup running</strong> since {e(svc.get('ExecMainStartTimestamp'))} "
            f"(PID {e(svc.get('MainPID'))}).</p>"
            f"<div class='bar'><div style='width:{data['progress_pct']}%'></div></div>"
            f"<p class='muted'>~{data['progress_pct']}% of the backup tree read "
            f"({e(fmt_bytes(io.get('rchar', 0)))} / {e(fmt_bytes(data['total_bytes']))} bytes; approximate while scanning). "
            f"Network: {e(fmt_bytes(svc.get('IPEgressBytes')))} out, {e(fmt_bytes(svc.get('IPIngressBytes')))} in. "
            f"Memory: {e(fmt_bytes(svc.get('MemoryCurrent')))}.</p>"
        )
    else:
        parts.append(
            f"<p>Backup unit state: <strong>{e(svc.get('ActiveState'))}/{e(svc.get('SubState'))}</strong>, "
            f"result: <strong>{e(svc.get('Result'))}</strong>, last exit: {e(svc.get('ExecMainExitTimestamp'))}.</p>"
        )
    if latest:
        parts.append(
            f"<p>Latest snapshot: <code>{e(latest.get('short_id', latest.get('id', '?')))}</code> "
            f"at {e(latest.get('time', '?'))}.</p>"
        )
    parts.append("</div>")

    parts.append("<h2>Snapshots</h2>")
    if snap.get("error"):
        parts.append(f"<div class='card red'>restic snapshots error: <code>{e(snap['error'])}</code></div>")
    elif not snap.get("snapshots"):
        parts.append("<div class='card'>No snapshots yet.</div>")
    else:
        parts.append("<table><tr><th>ID</th><th>Time</th><th>Host</th><th>Paths</th><th>Tags</th></tr>")
        for s in reversed(snap["snapshots"][-20:]):
            paths = ", ".join(s.get("paths") or [])
            tags = ", ".join(s.get("tags") or [])
            parts.append(
                "<tr>"
                f"<td><code>{e(s.get('short_id', s.get('id', '?')))}</code></td>"
                f"<td>{e(s.get('time', '?'))}</td>"
                f"<td>{e(s.get('hostname', ''))}</td>"
                f"<td>{e(paths)}</td>"
                f"<td>{e(tags)}</td>"
                "</tr>"
            )
        parts.append("</table>")

    parts.append("<h2>Timers</h2>")
    if data["timers_error"]:
        parts.append(f"<div class='card red'>{e(data['timers_error'])}</div>")
    else:
        parts.append("<table><tr><th>Timer</th><th>Activates</th><th>Next</th><th>Last</th></tr>")
        for t in data["timers"]:
            parts.append(
                f"<tr><td>{e(t['unit'])}</td><td>{e(t['activates'])}</td>"
                f"<td>{e(t['next'])}</td><td>{e(t['last'])}</td></tr>"
            )
        parts.append("</table>")

    parts.append("<h2>Units</h2><table><tr><th>Unit</th><th>State</th><th>Result</th><th>Last exit</th><th>Status</th></tr>")
    for label, key in (("backup", "service"), ("prune", "prune"), ("check", "check")):
        u = data[key]
        parts.append(
            f"<tr><td>{e(UNITS[label])}</td><td>{e(u.get('ActiveState'))}/{e(u.get('SubState'))}</td>"
            f"<td>{e(u.get('Result'))}</td><td>{e(u.get('ExecMainExitTimestamp'))}</td>"
            f"<td>{e(u.get('ExecMainStatus'))}</td></tr>"
        )
    parts.append("</table>")

    parts.append("<h2>Recent logs</h2>")
    for label in ("backup", "prune", "check"):
        parts.append(f"<h3>{e(label)}</h3><pre>{e(data['journal'][label])}</pre>")

    parts.append("</body></html>")
    return "".join(parts)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] in ("/api", "/status.json"):
            body = json.dumps(collect(), default=str).encode()
            ctype = "application/json"
        elif self.path.split("?")[0] in ("/", "/index.html"):
            body = render(collect()).encode()
            ctype = "text/html; charset=utf-8"
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print(f"backup-status listening on {HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
