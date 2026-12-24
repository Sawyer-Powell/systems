#!/usr/bin/env python3
"""Read-only dashboard for couchtop's restic B2 backups."""
import html
import json
import os
import re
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
INCLUDE_FILE = "/run/restic-backups-couchtop/includes"
CACHE = {}
CACHE_LOCK = threading.Lock()
SNAP_LOCK = threading.Lock()
SNAP_STATE = {"snapshots": [], "error": None, "updated": 0, "loading": True}
MON_LOCK = threading.Lock()
MON_STATE = {"stage": "idle", "read_bps": 0, "write_bps": 0, "net_bps": 0,
             "pct": 0.0, "raw_pct": 0.0, "rchar": 0, "egress": 0, "updated": 0}
STAGES = {
    "starting": ("Starting backup", "Preparing the repository and source list."),
    "scanning": ("Reading files", "Reading, chunking, and compressing source files."),
    "scanning_uploading": ("Reading and uploading", "Reading files while streaming packs to B2."),
    "uploading": ("Uploading to B2", "File scan complete. The snapshot is created when the upload finishes."),
    "finalizing": ("Finalizing snapshot", "Writing repository indexes and snapshot metadata."),
}


def run(cmd, timeout=15):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"timeout after {timeout}s"
    except Exception as ex:
        return 1, "", str(ex)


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
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return str(n)


def fmt_rate(n):
    return f"{fmt_bytes(n)}/s"


def fmt_elapsed(start_str):
    try:
        t = datetime.strptime(start_str.strip(), "%a %Y-%m-%d %H:%M:%S %Z")
    except Exception:
        return ""
    sec = max(0, int((datetime.now() - t).total_seconds()))
    if sec < 60:
        return f"{sec}s"
    if sec < 3600:
        return f"{sec // 60}m {sec % 60}s"
    return f"{sec // 3600}h {(sec % 3600) // 60}m"


def e(x):
    return html.escape("" if x is None else str(x), quote=True)


def fmt_int(n):
    try:
        return f"{int(n):,}"
    except (TypeError, ValueError):
        return "—"


def plural(n, word):
    return f"{fmt_int(n)} {word}" + ("" if int(n) == 1 else "s")


def fmt_sys_time(s):
    s = (s or "").strip()
    if not s:
        return "—"
    parts = s.split(" ", 1)
    return parts[1] if len(parts) == 2 and parts[0].isalpha() else s


def env_value(svc, key):
    val = svc.get("Environment", "")
    m = re.search(r"(?:^|\s)" + re.escape(key) + r"=([^\s]+)", val)
    return m.group(1) if m else ""


def service_props(unit):
    props = ("ActiveState,SubState,Result,MainPID,ExecMainStatus,ExecMainStartTimestamp,"
             "ExecMainExitTimestamp,MemoryCurrent,CPUUsageNSec,IPIngressBytes,IPEgressBytes,Environment")
    rc, out, err = run(["systemctl", "show", unit, "-p", props], timeout=5)
    d = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            d[k] = v
    d["_error"] = err.strip() if rc != 0 else ""
    return d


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


def fmt_epoch_usec(v):
    try:
        sec = float(v) / 1_000_000
    except (TypeError, ValueError):
        return "—"
    return datetime.fromtimestamp(sec).astimezone().strftime("%Y-%m-%d %H:%M:%S %Z") if sec > 0 else "—"


def timer_rows():
    units = [UNITS[k] + ".timer" for k in ("backup", "prune", "check")]
    rc, out, err = run(["systemctl", "list-timers", "--all", "--no-pager", "--output=json"] + units, timeout=5)
    if rc != 0:
        return {}, err.strip()
    try:
        data = json.loads(out or "[]")
    except Exception as ex:
        return {}, str(ex)
    rows = {}
    for t in data:
        rows[t.get("unit", "")] = {
            "unit": t.get("unit", ""), "activates": t.get("activates", ""),
            "next": fmt_epoch_usec(t.get("next", 0)), "last": fmt_epoch_usec(t.get("last", 0)),
        }
    return rows, ""


def journal_lines(unit, n=120):
    rc, out, _ = run(["journalctl", "-u", unit, "-n", str(n), "--no-pager", "-o", "short-iso"], timeout=5)
    return out.splitlines() if rc == 0 else []


def restic_progress():
    prog = None
    for line in journal_lines(UNITS["backup"] + ".service", 250):
        idx = line.find("{")
        if idx < 0:
            continue
        try:
            obj = json.loads(line[idx:])
        except Exception:
            continue
        if obj.get("message_type") == "status":
            prog = obj
    return prog


def snapshot_refresh():
    rc, out, err = run([RESTIC, "snapshots", "--json", "--no-lock"], timeout=30)
    if rc != 0:
        val = {"error": (err.strip() or out.strip() or f"exit {rc}")[:500]}
    else:
        try:
            val = {"snapshots": json.loads(out or "[]")}
        except Exception as ex:
            val = {"error": f"bad json: {ex}"}
    with SNAP_LOCK:
        SNAP_STATE.update(val)
        SNAP_STATE["updated"] = time.time()
        SNAP_STATE["loading"] = False


def snapshot_loop():
    while True:
        try:
            snapshot_refresh()
        except Exception as ex:
            with SNAP_LOCK:
                SNAP_STATE.update({"error": str(ex), "updated": time.time(), "loading": False})
        time.sleep(120)


def snapshots():
    with SNAP_LOCK:
        return dict(SNAP_STATE)


def monitor_state():
    with MON_LOCK:
        return dict(MON_STATE)


def scan_path(path):
    total = 0
    files = 0
    if os.path.isdir(path):
        for root, _dirs, names in os.walk(path):
            for name in names:
                try:
                    st = os.lstat(os.path.join(root, name))
                    if not os.path.islink(os.path.join(root, name)):
                        total += st.st_size
                        files += 1
                except OSError:
                    pass
    else:
        try:
            st = os.lstat(path)
            total = 0 if os.path.islink(path) else st.st_size
            files = 0 if os.path.islink(path) else 1
        except OSError:
            pass
    return total, files


def includes_file_paths():
    try:
        with open(INCLUDE_FILE) as f:
            paths = [line.strip() for line in f if line.strip()]
            if paths:
                return paths
    except OSError:
        pass
    # The runtime include file is removed after a run; read the unit's static
    # include list from the pre-start script so this follows NixOS config.
    rc, out, _ = run(["systemctl", "show", UNITS["backup"] + ".service", "-p", "ExecStartPre"], timeout=5)
    m = re.search(r"path=([^ ;]+)", out)
    if m:
        try:
            script = open(m.group(1)).read()
            m2 = re.search(r"(/nix/store/\S+-staticPaths)", script)
            if m2:
                with open(m2.group(1)) as f:
                    paths = [line.strip() for line in f if line.strip()]
                    if paths:
                        return paths
        except OSError:
            pass
    return []


def source_breakdown():
    def calc():
        includes = includes_file_paths()
        items = []
        root = "/bigdata/backup"
        if os.path.isdir(root):
            for name in sorted(os.listdir(root)):
                path = os.path.join(root, name)
                size, files = scan_path(path)
                items.append({"path": path, "size": size, "files": files})
        for path in includes:
            if path == root or path.startswith(root + "/"):
                continue
            size, files = scan_path(path)
            items.append({"path": path, "size": size, "files": files})
        items.sort(key=lambda x: x["path"])
        return {"items": items, "total_bytes": sum(i["size"] for i in items),
                "total_files": sum(i["files"] for i in items), "include_count": len(includes)}
    return cached("sources", 180, calc)


def total_bytes():
    return source_breakdown().get("total_bytes", 0)


def monitor_loop():
    prev = None
    while True:
        try:
            svc = service_props(UNITS["backup"] + ".service")
            pid = svc.get("MainPID", "0")
            running = svc.get("ActiveState") in ("active", "activating") and pid not in ("", "0", None)
            now = time.time()
            if running:
                io = proc_io(pid)
                rchar, wchar = io.get("rchar", 0), io.get("wchar", 0)
                try:
                    egress = int(svc.get("IPEgressBytes", "0") or 0)
                except ValueError:
                    egress = 0
                total = total_bytes()
                raw_pct = min(100.0, rchar * 100.0 / total) if total and rchar else 0.0
                pct = min(99.0, raw_pct)
                if prev and prev["pid"] == pid:
                    dt = max(now - prev["t"], 0.2)
                    old = monitor_state()
                    read_bps = old["read_bps"] * 0.6 + max(0.0, (rchar - prev["rchar"]) / dt) * 0.4
                    write_bps = old["write_bps"] * 0.6 + max(0.0, (wchar - prev["wchar"]) / dt) * 0.4
                    net_bps = old["net_bps"] * 0.6 + max(0.0, (egress - prev["egress"]) / dt) * 0.4
                    if raw_pct >= 99.5:
                        stage = "uploading" if net_bps > 20_000 else "finalizing"
                    elif read_bps > 200_000:
                        stage = "scanning_uploading" if net_bps > 50_000 else "scanning"
                    elif net_bps > 20_000:
                        stage = "uploading"
                    else:
                        stage = "finalizing"
                else:
                    read_bps = write_bps = net_bps = 0.0
                    stage = "starting"
                prev = {"pid": pid, "t": now, "rchar": rchar, "wchar": wchar, "egress": egress}
                with MON_LOCK:
                    MON_STATE.update({"stage": stage, "read_bps": round(read_bps), "write_bps": round(write_bps),
                                      "net_bps": round(net_bps), "pct": round(pct, 1), "raw_pct": round(raw_pct, 1),
                                      "rchar": rchar, "egress": egress, "updated": now})
            else:
                prev = None
                with MON_LOCK:
                    MON_STATE.update({"stage": "idle", "read_bps": 0, "write_bps": 0, "net_bps": 0, "updated": now})
        except Exception:
            pass
        time.sleep(2)


def collect():
    svc = service_props(UNITS["backup"] + ".service")
    prune = service_props(UNITS["prune"] + ".service")
    check = service_props(UNITS["check"] + ".service")
    timers, timer_err = timer_rows()
    snaps = snapshots()
    mon = monitor_state()
    prog = restic_progress()
    sources = source_breakdown()
    pid = svc.get("MainPID", "0")
    io = proc_io(pid)
    running = svc.get("ActiveState") in ("active", "activating") and pid not in ("", "0", None)
    snap_list = snaps.get("snapshots", [])
    latest = snap_list[-1] if snap_list else None
    stage = mon.get("stage", "idle") if running else "idle"
    prog_pct = None
    if prog and isinstance(prog.get("percent_done"), (int, float)):
        prog_pct = max(0.0, min(100.0, prog["percent_done"] * 100.0))

    if not running and svc.get("Result") in ("exit-code", "signal", "timeout", "watchdog"):
        health, color, headline = "Backup failed", "red", "The last backup run failed"
        desc = "Check the recent logs below."
    elif running:
        health, color = "Backup running", "amber"
        headline, desc = STAGES.get(stage, ("Backup running", ""))
    elif snaps.get("error"):
        health, color, headline = "Repository error", "red", "Could not read snapshots"
        desc = "The snapshot list could not be fetched from B2."
    elif not latest:
        health, color, headline = "No snapshots yet", "amber", "No completed backups yet"
        desc = "A snapshot appears after the first upload commits."
    else:
        health, color, headline = "Healthy", "green", f"Last snapshot {latest.get('short_id', latest.get('id', '?'))}"
        desc = f"Completed at {latest.get('time', '?')}. No backup is running right now."

    start = fmt_sys_time(svc.get("ExecMainStartTimestamp", ""))
    repo = env_value(svc, "RESTIC_REPOSITORY") or "restic repository"
    egress = svc.get("IPEgressBytes", "0")
    ingress = svc.get("IPIngressBytes", "0")
    read_rate, net_rate, pct = mon.get("read_bps", 0), mon.get("net_bps", 0), mon.get("pct", 0)
    prog_line = ""
    if prog:
        prog_line = (f"\nrestic progress: {prog_pct:.1f}% · files {prog.get('files_done')}/{prog.get('total_files')}"
                     f" · bytes {fmt_bytes(prog.get('bytes_done'))}/{fmt_bytes(prog.get('total_bytes'))}"
                     f" · ETA {prog.get('seconds_remaining')}s")

    done_latest = (not running) and bool(latest)
    steps = []
    # 1 prepare
    if running or done_latest:
        prepare_status = "done"
    else:
        prepare_status = "pending"
    prepare_detail = "repository ready" if (running or done_latest) else "waiting"
    prepare_tip = (f"Repository: {repo}\nUnit: {UNITS['backup']}.service\nStarted: {start or '—'}\n"
                   f"Result: {svc.get('Result', '—')} · exit {svc.get('ExecMainStatus', '—')}")
    steps.append({"n": 1, "title": "Prepare", "status": prepare_status, "detail": prepare_detail, "tip": prepare_tip})

    # 2 read
    if running and stage in ("starting", "scanning", "scanning_uploading"):
        read_status = "active"
        read_detail = f"~{pct}% (approx) · {fmt_rate(read_rate)}" if stage == "scanning" else (
            f"~{pct}% (approx) · streaming" if stage == "scanning_uploading" else "starting…")
    elif running:
        read_status, read_detail = "done", "scan complete"
    elif done_latest:
        read_status, read_detail = "done", "complete"
    else:
        read_status, read_detail = "pending", "waiting"
    read_tip = (f"Sources: {plural(sources['include_count'], 'configured path')} · "
                f"{fmt_bytes(sources['total_bytes'])} · {plural(sources['total_files'], 'file')}\n"
                f"Read this run: {fmt_bytes(mon.get('rchar', io.get('rchar', 0)))} (includes re-reads; % approximate)\n"
                f"Read rate: {fmt_rate(read_rate)}{prog_line}")
    steps.append({"n": 2, "title": "Read files", "status": read_status, "detail": read_detail, "tip": read_tip,
                  "progress": pct if read_status == "active" and stage in ("scanning", "scanning_uploading") else None})

    # 3 upload
    if running and stage in ("scanning_uploading", "uploading"):
        up_status = "active"
        up_detail = f"{fmt_bytes(egress)} sent · {fmt_rate(net_rate)}"
        if prog_pct is not None:
            up_detail = f"{prog_pct:.1f}% · {up_detail}"
    elif running and stage == "finalizing":
        up_status, up_detail = "done", f"{fmt_bytes(egress)} sent"
    elif done_latest:
        up_status, up_detail = "done", "complete"
    else:
        up_status, up_detail = "pending", "waiting"
    up_tip = (f"Repository: {repo}\nSent: {fmt_bytes(egress)} out · {fmt_bytes(ingress)} in\nRate: {fmt_rate(net_rate)}"
              + (prog_line or "\nExact progress is unavailable for this run; it started before JSON progress was enabled."))
    steps.append({"n": 3, "title": "Upload to B2", "status": up_status, "detail": up_detail, "tip": up_tip,
                  "progress": prog_pct if up_status == "active" and prog_pct is not None else None})

    # 4 commit
    if running and stage == "finalizing":
        commit_status, commit_detail = "active", "writing snapshot…"
    elif done_latest:
        commit_status, commit_detail = "done", f"{latest.get('short_id', latest.get('id', '?'))} · {latest.get('time', '?')}"
    else:
        commit_status, commit_detail = "pending", "after upload"
    commit_tip = (f"Latest snapshot: {latest.get('short_id', latest.get('id', '?'))} at {latest.get('time', '?')}"
                  if latest else "No snapshot exists yet.")
    steps.append({"n": 4, "title": "Commit snapshot", "status": commit_status, "detail": commit_detail, "tip": commit_tip})

    maintenance = []
    for key in ("prune", "check"):
        u = prune if key == "prune" else check
        tm = timers.get(UNITS[key] + ".timer", {})
        maintenance.append({
            "name": key, "unit": UNITS[key] + ".service",
            "next": tm.get("next", "—"), "last": tm.get("last", "—"),
            "state": f"{u.get('ActiveState', '—')}/{u.get('SubState', '—')}", "result": u.get("Result", "—"),
            "tip": (f"Unit: {UNITS[key]}.service\nNext: {tm.get('next', '—')}\nLast: {tm.get('last', '—')}\n"
                    f"State: {u.get('ActiveState', '—')}/{u.get('SubState', '—')} · {u.get('Result', '—')}\n"
                    f"Last exit: {u.get('ExecMainExitTimestamp', '') or '—'}"),
        })

    return {
        "health": {"label": health, "color": color}, "headline": headline, "description": desc,
        "running": running, "stage": stage, "repo": repo, "service": svc, "prune": prune, "check": check,
        "timers": timers, "timers_error": timer_err, "snapshots": snaps, "latest": latest,
        "sources": sources, "monitor": mon, "progress": prog,
        "progress_pct": prog_pct if prog_pct is not None else pct,
        "scan_complete": running and stage in ("uploading", "finalizing"),
        "steps": steps, "maintenance": maintenance,
        "disk": shutil.disk_usage("/bigdata")._asdict() if os.path.exists("/bigdata") else None,
        "journal": {k: "\n".join(journal_lines(UNITS[k] + ".service", n))
                    for k, n in (("backup", 25), ("prune", 8), ("check", 8))},
    }


CSS = """
:root{--bg:#f5f6f8;--card:#fff;--line:#dfe4ec;--text:#1f2937;--muted:#667085;--pad:20px;--gap:16px;--radius:10px}
*{box-sizing:border-box}
body{font:15px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;margin:0;color:var(--text);background:var(--bg)}
main{max-width:1000px;margin:0 auto;padding:28px 20px 56px}
header{margin:0 0 var(--gap)}
h1{font-size:1.55rem;line-height:1.2;margin:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:var(--pad);margin:0 0 var(--gap)}
.muted{color:var(--muted);font-size:.88rem}
.badge{display:inline-block;padding:3px 10px;border-radius:99px;font-weight:650;font-size:.82rem}
.green{background:#dcfce7;color:#166534}.amber{background:#fef3c7;color:#92400e}.red{background:#fee2e2;color:#991b1b}
.hero-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
a{color:#1d4ed8}
.hero-title{font-size:1.35rem;line-height:1.3;font-weight:650;margin:0 0 6px;color:#111827}
.hero-desc{margin:0 0 14px;color:#4b5563;font-size:.95rem}
.meta{display:flex;flex-wrap:wrap;gap:6px 22px;padding:10px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);margin:0 0 14px;font-size:.88rem;color:var(--muted)}
.meta b{color:var(--text);font-weight:600}
.steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
@media(max-width:800px){.steps{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:480px){.steps{grid-template-columns:1fr}}
.step{position:relative;border:1px solid var(--line);border-radius:8px;padding:12px;background:#fafbfc;min-height:104px;outline:none}
.step.done{border-color:#bbf7d0;background:#f6fdf8}
.step.active{border-color:#93c5fd;background:#f0f7ff}
.step.pending > :not(.tooltip){opacity:.72}
.step-head{display:flex;justify-content:space-between;font-size:.75rem;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px}
.step.done .step-icon{color:#15803d}.step.active .step-icon{color:#1d4ed8}
.step-title{font-weight:650;font-size:.95rem;margin-bottom:3px}
.step-detail{font-size:.84rem;color:#546174;overflow-wrap:anywhere}
.bar{height:8px;background:#e5e9f0;border-radius:99px;overflow:hidden;margin:8px 0 0}
.bar>div{height:100%;background:#3b82f6;transition:width 1.2s linear;border-radius:99px}
.tooltip{display:none;position:absolute;z-index:20;left:0;top:calc(100% + 6px);width:min(340px,90vw);background:#111827;color:#f9fafb;padding:10px 12px;border-radius:8px;font-size:.82rem;line-height:1.45;white-space:pre-line;box-shadow:0 8px 24px rgba(15,23,42,.22)}
.step:hover .tooltip,.step:focus .tooltip,.source:hover .tooltip,.source:focus .tooltip,.maint-card:hover .tooltip,.maint-card:focus .tooltip{display:block}
.section-title{font-size:.78rem;font-weight:650;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin:0 0 10px}
.card-sub{margin:0 0 8px;color:var(--muted);font-size:.88rem}
.source{display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid #eef1f5;position:relative;outline:none}
.source:last-of-type{border-bottom:0}
.path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.84rem;overflow-wrap:anywhere}
.source-side{color:var(--muted);white-space:nowrap;font-size:.86rem;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;font-size:.9rem}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #eef1f5;vertical-align:top}
th{font-size:.76rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:650}
td code{font-size:.84rem}
.maint{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:600px){.maint{grid-template-columns:1fr}}
.maint-card{position:relative;border:1px solid var(--line);border-radius:8px;padding:12px;background:#fafbfc;outline:none}
.maint-card h3{font-size:.92rem;margin:0 0 8px;font-weight:650}
.row{display:flex;justify-content:space-between;gap:8px;font-size:.85rem;color:#546174;padding:2px 0}
.row span:last-child{color:var(--text);text-align:right}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem}
details{margin-top:4px}
summary{cursor:pointer;font-weight:600;color:#344054}
pre{background:#111827;color:#e5e7eb;padding:12px;border-radius:8px;overflow:auto;font-size:12px;line-height:1.45;max-height:300px}
"""


def render_dashboard(data):
    svc, mon, snap, sources = data["service"], data["monitor"], data["snapshots"], data["sources"]
    out = []
    out.append(
        "<section class='card'>"
        f"<div class='hero-top'><span class='badge {e(data['health']['color'])}'>{e(data['health']['label'])}</span>"
        f"<span class='muted'>refreshed {e(datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z'))} · <a href='/api'>JSON</a></span></div>"
        f"<h2 class='hero-title'>{e(data['headline'])}</h2>"
        f"<p class='hero-desc'>{e(data['description'])}</p>"
    )
    meta = []
    if data["running"]:
        meta.append(f"<span>Running since <b>{e(fmt_sys_time(svc.get('ExecMainStartTimestamp', '')))}</b> ({e(fmt_elapsed(svc.get('ExecMainStartTimestamp', '')))})</span>")
    else:
        meta.append(f"<span>Last exit <b>{e(fmt_sys_time(svc.get('ExecMainExitTimestamp') or ''))}</b></span>")
        meta.append(f"<span>Result <b>{e(svc.get('Result') or '—')}</b></span>")
    meta.append(f"<span>Memory <b>{e(fmt_bytes(svc.get('MemoryCurrent')))}</b></span>")
    meta.append(f"<span>Data set <b>{e(fmt_bytes(sources['total_bytes']))} · {plural(sources['total_files'], 'file')}</b></span>")
    out.append("<div class='meta'>" + "".join(meta) + "</div>")

    icons = {"done": "✓", "active": "●", "pending": "○"}
    out.append("<div class='steps'>")
    for st in data["steps"]:
        status = st["status"]
        out.append(
            f"<div class='step {status}' tabindex='0'>"
            f"<div class='step-head'><span>Step {st['n']}</span><span class='step-icon'>{icons.get(status, '○')}</span></div>"
            f"<div class='step-title'>{e(st['title'])}</div>"
            f"<div class='step-detail'>{e(st['detail'])}</div>"
        )
        if st.get("progress") is not None:
            out.append(f"<div class='bar'><div style='width:{st['progress']}%'></div></div>")
        out.append(f"<div class='tooltip'>{e(st['tip'])}</div></div>")
    out.append("</div></section>")

    out.append("<section class='card'><h2 class='section-title'>Backed up paths</h2>")
    out.append(f"<p class='card-sub'>{plural(len(sources['items']), 'path')} · {e(fmt_bytes(sources['total_bytes']))} across {plural(sources['total_files'], 'file')}</p>")
    big = [i for i in sources["items"] if i["size"] >= 20 * 1024 * 1024]
    small = [i for i in sources["items"] if i["size"] < 20 * 1024 * 1024]
    rows = list(big)
    if len(small) > 1:
        rows.append({
            "path": f"other ({len(small)} small paths)",
            "size": sum(i["size"] for i in small),
            "files": sum(i["files"] for i in small),
            "tip": "\n".join(f"{i['path']} · {fmt_bytes(i['size'])} · {plural(i['files'], 'file')}" for i in small),
        })
    elif small:
        rows.extend(small)
    for item in rows:
        tip = item.get("tip") or f"{item['path']}\n{plural(item['files'], 'file')} · {fmt_bytes(item['size'])}"
        out.append(
            f"<div class='source' tabindex='0'><span class='path'>{e(item['path'])}</span>"
            f"<span class='source-side'>{e(fmt_bytes(item['size']))} · {plural(item['files'], 'file')}</span>"
            f"<div class='tooltip'>{e(tip)}</div></div>"
        )
    out.append(f"<p class='muted' style='margin:10px 0 0'>Repository: <span class='mono'>{e(data['repo'])}</span></p></section>")

    out.append("<section class='card'><h2 class='section-title'>Snapshots</h2>")
    if snap.get("error"):
        out.append(f"<p class='muted'>restic snapshots error: <code>{e(snap['error'])}</code></p>")
    elif snap.get("loading"):
        out.append("<p class='muted'>Loading snapshots…</p>")
    elif not snap.get("snapshots"):
        out.append("<p class='muted'>No completed snapshot yet.</p>")
    else:
        out.append("<table><tr><th>Snapshot</th><th>Time</th><th>Host</th><th>Paths</th><th>Tags</th></tr>")
        for s in reversed(snap["snapshots"][-20:]):
            out.append(
                f"<tr><td><code>{e(s.get('short_id', s.get('id', '?')))}</code></td>"
                f"<td>{e(s.get('time', '?'))}</td><td>{e(s.get('hostname', ''))}</td>"
                f"<td>{e(', '.join(s.get('paths') or []))}</td><td>{e(', '.join(s.get('tags') or []))}</td></tr>"
            )
        out.append("</table>")
    out.append("</section>")

    out.append("<section class='card'><h2 class='section-title'>Timers</h2><div class='maint'>")
    for m in data["maintenance"]:
        out.append(
            f"<div class='maint-card' tabindex='0'><h3>{e(m['name'])}</h3>"
            f"<div class='row'><span>Next</span><span>{e(m['next'])}</span></div>"
            f"<div class='row'><span>Last</span><span>{e(m['last'])}</span></div>"
            f"<div class='row'><span>State</span><span>{e(m['state'])} · {e(m['result'])}</span></div>"
            f"<div class='tooltip'>{e(m['tip'])}</div></div>"
        )
    out.append("</div></section>")

    out.append("<section class='card'><details><summary>Logs</summary>")
    for label in ("backup", "prune", "check"):
        out.append(f"<h3 class='section-title' style='margin-top:12px'>{e(label)}</h3><pre>{e(data['journal'][label])}</pre>")
    out.append("</details></section>")
    return "".join(out)


def full_page(data):
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        "<title>couchtop backups</title><style>" + CSS + "</style></head><body><main>"
        "<header><h1>couchtop backups</h1></header>"
        "<div id='dash'>" + render_dashboard(data) + "</div>"
        "</main><script>"
        "let busy=false;const dash=document.getElementById('dash');"
        "function paused(){const a=document.activeElement;return dash.querySelector('.step:hover,.source:hover,.maint-card:hover,details[open]')||(a&&dash.contains(a));}"
        "async function tick(){if(busy||paused())return;busy=true;"
        "try{const r=await fetch('/fragment',{cache:'no-store'});if(r.ok){const t=await r.text();if(t!==dash.dataset.last){dash.innerHTML=t;dash.dataset.last=t;}}}"
        "catch(e){}finally{busy=false}}"
        "dash.dataset.last=dash.innerHTML;setInterval(tick,5000);"
        "</script></body></html>"
    )


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/api", "/status.json"):
            body, ctype = json.dumps(collect(), default=str).encode(), "application/json"
        elif path == "/fragment":
            body, ctype = render_dashboard(collect()).encode(), "text/html; charset=utf-8"
        elif path in ("/", "/index.html"):
            body, ctype = full_page(collect()).encode(), "text/html; charset=utf-8"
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
    threading.Thread(target=snapshot_loop, daemon=True).start()
    threading.Thread(target=monitor_loop, daemon=True).start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
