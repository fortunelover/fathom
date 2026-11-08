# -*- coding: utf-8 -*-
"""HouseRadar CLI —— 宿主入口，零源知识：只跟 core.registry 打交道

用法：
  run.py sources                     # 插件面可见性（能力声明核验）
  run.py parse-file <缓存页.html> [--source S]  # 离线解析入库（开发/复盘，零请求）
  run.py fetch [district] [--page N] [--source S]  # 慢速实抓（频控/熔断内建）
  run.py nl "自然语言找房"            # AI 解析筛选 → 查库
  run.py export                      # 导出 CSV
  run.py status                      # 库内统计
"""
import argparse
import csv
import io
import json
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from core import registry  # noqa: E402
from core.db import connect, DB_PATH, upsert_listing  # noqa: E402
from core.query import build_sql  # noqa: E402

CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


def _pick_list_plugin(name=None):
    """采集面只列声明且实现了 list 的插件；指定名字时核验其可见性"""
    visible = registry.sources_for("list")
    if name:
        for p in visible:
            if p.SOURCE == name:
                return p
        raise SystemExit(f"[{name}] 不在采集面（未声明/未实现 list，或渠道不符）——能力声明=通行证")
    if not visible:
        raise SystemExit("采集面当前没有可见插件")
    return visible[0]


def cmd_sources(args):
    print("== 插件注册表（声明 ∩ 有处理器 = 可见能力）：")
    reg = registry.registry()
    if not reg:
        print("  （空）")
    for name, p in reg.items():
        verified = registry.verified_capabilities(p)
        claimed_only = set(p.CAPABILITIES) - verified
        print(f"  {name}: 可见能力 {sorted(verified) or '无'} | 渠道 {sorted(p.CHANNELS) or '无'} | 依赖 {sorted(p.NEEDS)}")
        if claimed_only:
            print(f"    ⚠ 虚报已降级不可见: {sorted(claimed_only)}（声明≠计划）")
        for cap, meth in registry.HANDLERS.items():
            mark = "✅" if cap in verified else "✗"
            print(f"    {mark} {cap} 面")
    print("\n未注册（进场=新增 plugins/*.py，宿主零改动）：",
          "、".join(s for s in CFG["sources"] if s not in reg) or "无")


def cmd_parse_file(args):
    plugin = _pick_list_plugin(args.source)
    html = Path(args.file).read_text(encoding="utf-8", errors="ignore")
    recs = plugin.parse_list_html(html)
    if not recs:
        print("0 条——解析失败或页面为空")
        return 1
    conn = connect()
    changed = 0
    for rec in recs:
        _, ch = upsert_listing(conn, rec)
        changed += ch
    conn.commit()
    print(f"[{plugin.SOURCE}] 解析 {len(recs)} 条入库（{DB_PATH}），变动 {changed} 条；样例：")
    for r in recs[:3]:
        print(f"  {r.get('community_name')} | {r.get('layout')} | {r.get('area_sqm')}㎡ | "
              f"{r.get('total_price_wan')}万 | {r.get('unit_price')}元/㎡ | {r.get('district')}{r.get('bizcircle') or ''} | {r.get('follow_text')}")
    return 0


def cmd_fetch(args):
    plugin = _pick_list_plugin(args.source)
    cfg = CFG["sources"][plugin.SOURCE]
    conn = connect()
    n, counts = plugin.fetch_list(conn, cfg, district=args.district, page=args.page)
    print(f"[{plugin.SOURCE}] 实抓入库 {n} 条（新 {counts['new']} · 调价 {counts['price']} · 无变化 {counts['same']}）")


def cmd_fetch_all(args):
    """三源切片战役（逻辑住 core.crawl，服务内定时器共用）；日志落 data/crawl.log"""
    from core.crawl import fetch_all

    log_fp = open(ROOT / "data" / "crawl.log", "a", encoding="utf-8")

    def log(msg):
        print(msg, flush=True)
        log_fp.write(msg + "\n")
        log_fp.flush()

    fetch_all(CFG, log=log)


def cmd_fetch_community(args):
    plugin = registry.registry().get(args.source)
    if not plugin or "community" not in registry.verified_capabilities(plugin):
        raise SystemExit(f"[{args.source}] 不在小区档案面（未声明/未实现 community）")
    cfg = CFG["sources"][plugin.SOURCE]
    conn = connect()
    rec = plugin.fetch_community(conn, cfg, community_id=args.id)
    print(f"[{plugin.SOURCE}] 小区档案入库:", json.dumps(rec, ensure_ascii=False, indent=2)[:600])


def cmd_nl(args):
    import ai
    ai.load(CFG)
    f = ai.nl2filter(args.query)
    print("AI 筛选条件：", json.dumps(f, ensure_ascii=False))
    sql, params = build_sql(f)
    rows = connect().execute(sql, params).fetchall()
    print(f"\n命中 {len(rows)} 条：")
    for r in rows:
        print(f"  [{r['total_price_wan']}万/{r['unit_price']}元㎡] {r['community_name']} {r['layout']} "
              f"{r['area_sqm']}㎡ {r['orientation'] or ''} {r['floor_desc'] or ''} {r['build_year'] or ''}年 "
              f"| {r['follow_text'] or ''} | {r['url']}")


def cmd_serve(args):
    import server
    server.serve(port=args.port, host=args.host)


def cmd_export(args):
    conn = connect()
    out = ROOT / "data" / "export"
    out.mkdir(parents=True, exist_ok=True)
    path = out / "listings.csv"
    rows = conn.execute("SELECT * FROM listing ORDER BY district, community_name, total_price_wan").fetchall()
    with open(path, "w", newline="", encoding="utf-8-sig") as fp:
        w = csv.writer(fp)
        w.writerow(rows[0].keys() if rows else ["empty"])
        for r in rows:
            w.writerow([r[k] for k in r.keys()])
    print(f"导出 {len(rows)} 条 → {path}")


def cmd_status(args):
    conn = connect()
    for r in conn.execute("SELECT source, COUNT(*) n, SUM(active) act FROM listing GROUP BY source"):
        print(f"{r['source']}: {r['n']} 条（在架 {r['act']}）")
    logs = conn.execute("SELECT COUNT(*) n FROM price_log").fetchone()["n"]
    print(f"价格流水：{logs} 条")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("sources")
    pf = sub.add_parser("parse-file")
    pf.add_argument("file")
    pf.add_argument("--source", default=None)
    fc = sub.add_parser("fetch")
    fc.add_argument("district", nargs="?", default=None)
    fc.add_argument("--page", type=int, default=1)
    fc.add_argument("--source", default=None)
    sub.add_parser("fetch-all")
    fcm = sub.add_parser("fetch-community")
    fcm.add_argument("--source", default="leyoujia")
    fcm.add_argument("--id", default=None)
    nl = sub.add_parser("nl")
    nl.add_argument("query")
    sv = sub.add_parser("serve")
    sv.add_argument("--port", type=int, default=8900)
    sv.add_argument("--host", default="0.0.0.0")
    sub.add_parser("export")
    sub.add_parser("status")
    args = p.parse_args()
    {"sources": cmd_sources, "parse-file": cmd_parse_file, "fetch": cmd_fetch,
     "fetch-all": cmd_fetch_all, "fetch-community": cmd_fetch_community, "nl": cmd_nl,
     "serve": cmd_serve, "export": cmd_export, "status": cmd_status}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main() or 0)
