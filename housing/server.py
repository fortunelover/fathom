# -*- coding: utf-8 -*-
"""零依赖 Web 服务（纯 stdlib http.server，不加框架——与 kande 的零依赖哲学对齐）

页面：web/index.html（毛坯看板，M2 出样稿再品味化）
API：
  GET  /                     看板页
  GET  /api/listings         ?district=&min_wan=&max_wan=&rooms=&q=&limit=
  GET  /api/nl?q=自然语言    AI 解析筛选 → 命中房源（走 router:4001）
  GET  /api/stats            库内统计
  GET  /api/sources          插件面可见性（声明∩处理器）
  GET  /api/price_log?id=    某房源调价流水
  GET  /export/listings.csv  全量导出
  POST /api/fetch?district=  触发一次慢速实抓（后台线程，40~90s 间隔+熔断）
  GET  /api/jobs             采集任务状态
启动：run.py serve [--port 8900]
"""
import csv
import datetime
import io
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import core.registry as registry
from core.db import connect
from core.query import build_sql

ROOT = Path(__file__).resolve().parent
CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))

JOBS = {"running": False, "started_at": None, "last": None}
JOB_LOCK = threading.Lock()
_AI_LOADED = False


def _ensure_ai():
    global _AI_LOADED
    if not _AI_LOADED:
        import ai
        ai.load(CFG)
        _AI_LOADED = True


def _job_fetch(district):
    try:
        visible = registry.sources_for("list")
        if not visible:
            raise RuntimeError("采集面当前没有可见插件")
        plugin = visible[0]
        cfg = CFG["sources"][plugin.SOURCE]
        conn = connect()
        n, changed = plugin.fetch_list(conn, cfg, district=district or None)
        JOBS["last"] = {"ok": True, "source": plugin.SOURCE, "district": district or "全城",
                        "fetched": n, "changed": changed, "at": time.strftime("%H:%M:%S")}
    except Exception as e:  # 熔断/HTTP 错误都记进任务态，别炸线程
        JOBS["last"] = {"ok": False, "error": str(e)[:300], "at": time.strftime("%H:%M:%S")}
    finally:
        with JOB_LOCK:
            JOBS["running"] = False


def _num_or_none(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


class Handler(BaseHTTPRequestHandler):
    server_version = "HouseRadar/0.1"

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path.startswith("/lib/"):
                # 本地静态（leaflet 等）：白名单 + 类型限制
                name = u.path[5:]
                if "/" in name or ".." in name or not re.fullmatch(r"[A-Za-z0-9._-]+", name):
                    self._send(403, {"error": "forbidden"})
                    return
                f = ROOT / "web" / "lib" / name
                if not f.exists():
                    self._send(404, {"error": "not found"})
                    return
                ctype = "application/javascript" if name.endswith(".js") else (
                    "text/css" if name.endswith(".css") else "application/octet-stream")
                self._send(200, f.read_bytes(), ctype)
            elif u.path in ("/", "/index.html"):
                # ?view=map|buildings 服务端直出地图初始态（绕开 JS 时序）
                html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
                q = u.query or ""
                view = "buildings" if "view=buildings" in q else ("map" if "view=map" in q else None)
                if view:
                    tab = {"map": "vtMap", "buildings": "vtBld"}[view]
                    html = (html
                            .replace('class="vtab on" id="vtList"', 'class="vtab" id="vtList"')
                            .replace(f'class="vtab" id="{tab}"', f'class="vtab on" id="{tab}"')
                            .replace('class="listwrap" id="listwrap"',
                                     'class="listwrap" id="listwrap" style="display:none"')
                            .replace('class="mapwrap" id="mapwrap"',
                                     'class="mapwrap" id="mapwrap" style="display:flex"')
                            + f"\n<script>window.addEventListener('load',function(){{setView('{view}');"
                              f"setTimeout(function(){{if(mapObj)mapObj.invalidateSize();}},400);}});</script>\n")
                self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
            elif u.path == "/api/stats":
                conn = connect()
                srcs = [dict(r) for r in conn.execute(
                    "SELECT source, COUNT(*) n, SUM(active) act FROM listing GROUP BY source")]
                logs = conn.execute("SELECT COUNT(*) n FROM price_log").fetchone()["n"]
                today = time.strftime("%Y-%m-%d")
                today_new = conn.execute(
                    "SELECT COUNT(*) n FROM listing WHERE first_seen LIKE ?", (today + "%",)).fetchone()["n"]
                today_price = conn.execute(
                    "SELECT COUNT(*) n FROM price_log WHERE ts LIKE ? AND listing_id IN "
                    "(SELECT listing_id FROM price_log GROUP BY listing_id HAVING COUNT(*) > 1)",
                    (today + "%",)).fetchone()["n"]
                districts = [dict(r) for r in conn.execute(
                    "SELECT district AS name, COUNT(*) n FROM listing "
                    "WHERE district IS NOT NULL GROUP BY district ORDER BY n DESC LIMIT 9")]
                communities = conn.execute(
                    "SELECT COUNT(DISTINCT community_name) n FROM listing WHERE community_name IS NOT NULL"
                ).fetchone()["n"]
                self._send(200, {"listings": srcs, "price_log": logs, "today_new": today_new,
                                 "today_price": today_price, "districts": districts,
                                 "communities": communities, "updated_at": time.strftime("%H:%M")})
            elif u.path == "/api/listings":
                f = {"districts": (q.get("district") or "").split(","),
                     "min_total_wan": _num_or_none(q.get("min_wan")),
                     "max_total_wan": _num_or_none(q.get("max_wan")),
                     "rooms": (q.get("rooms") or "").split(","),
                     "ref": q.get("ref"),
                     "orientation_contains": q.get("orient") or None,
                     "q": q.get("q")}
                sql, params = build_sql(f, limit=q.get("limit", 50))
                rows = [dict(r) for r in connect().execute(sql, params)]
                self._send(200, rows)
            elif u.path == "/api/nl":
                _ensure_ai()
                import ai
                f = ai.nl2filter(q.get("q", ""))
                sql, params = build_sql(f)
                rows = [dict(r) for r in connect().execute(sql, params)]
                self._send(200, {"filter": f, "rows": rows})
            elif u.path == "/api/sources":
                reg = registry.registry()
                out = [{"source": n, "capabilities": sorted(registry.verified_capabilities(p)),
                        "channels": sorted(p.CHANNELS), "needs": sorted(p.NEEDS)} for n, p in reg.items()]
                self._send(200, out)
            elif u.path == "/api/map":
                # 房源级落图：自带坐标优先，否则按小区名借 community_coords（跨源共享）
                rows = [dict(r) for r in connect().execute(
                    "SELECT l.id, l.source, l.community_name, l.district, l.layout, l.area_sqm, "
                    "l.total_price_wan, l.unit_price, l.price_tip, l.url, "
                    "COALESCE(l.lat, c.lat) AS mlat, COALESCE(l.lng, c.lng) AS mlng "
                    "FROM listing l LEFT JOIN community_coords c "
                    "ON c.name = l.community_name COLLATE NOCASE "
                    "WHERE l.active=1 AND (l.lat IS NOT NULL OR c.lat IS NOT NULL) LIMIT 500")]
                self._send(200, rows)
            elif u.path == "/api/communities":
                rows = [dict(r) for r in connect().execute(
                    "SELECT * FROM community ORDER BY fetched_at DESC LIMIT 200")]
                self._send(200, rows)
            elif u.path == "/api/price_log":
                rows = [dict(r) for r in connect().execute(
                    "SELECT ts, total_price_wan, unit_price FROM price_log WHERE listing_id=? ORDER BY ts",
                    (q.get("id", ""),))]
                self._send(200, rows)
            elif u.path == "/export/listings.csv":
                buf = io.StringIO()
                w = csv.writer(buf)
                rows = connect().execute(
                    "SELECT * FROM listing ORDER BY district, community_name, total_price_wan").fetchall()
                if rows:
                    w.writerow(rows[0].keys())
                    for r in rows:
                        w.writerow([r[k] for k in r.keys()])
                self._send(200, ("﻿" + buf.getvalue()).encode("utf-8"), "text/csv; charset=utf-8")
            elif u.path == "/api/jobs":
                self._send(200, JOBS)
            else:
                self._send(404, {"error": "not found"})
        except Exception as e:
            self._send(500, {"error": str(e)[:300]})

    def do_POST(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/api/fetch":
            with JOB_LOCK:
                if JOBS["running"]:
                    self._send(409, {"error": "已有采集任务在跑", "jobs": JOBS})
                    return
                JOBS["running"] = True
                JOBS["started_at"] = time.strftime("%H:%M:%S")
            threading.Thread(target=_job_fetch, args=(q.get("district", ""),), daemon=True).start()
            self._send(200, {"started": True, "note": "慢速采集，40~90s 间隔，见 /api/jobs"})
        else:
            self._send(404, {"error": "not found"})

    def log_message(self, fmt, *args):  # 安静点，只记错误
        if "/api/" not in (args[0] if args else ""):
            return


def _scheduler_thread():
    """容器内定时采集：daily_at 每天跑一轮 fetch_all，日志落 data/crawl.log"""
    import core.crawl as crawl

    while True:
        hh, mm = map(int, CFG.get("scheduler", {}).get("daily_at", "23:17").split(":"))
        now = datetime.datetime.now()
        nxt = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if nxt <= now:
            nxt += datetime.timedelta(days=1)
        time.sleep(max(30, (nxt - now).total_seconds()))
        with open(ROOT / "data" / "crawl.log", "a", encoding="utf-8") as fp:
            def _log(m):
                fp.write(m + "\n")
                fp.flush()
            try:
                crawl.fetch_all(CFG, log=_log)
            except Exception as e:
                _log(f"[scheduler] 出错: {e}")


def serve(port=8900, host="0.0.0.0"):
    if CFG.get("scheduler", {}).get("enabled"):
        threading.Thread(target=_scheduler_thread, daemon=True).start()
        print("定时采集已启用：每天", CFG["scheduler"].get("daily_at", "23:17"))
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"看房雷达服务 → http://127.0.0.1:{port}/ （绑定 {host}，Ctrl+C 停）")
    httpd.serve_forever()


if __name__ == "__main__":
    serve()
