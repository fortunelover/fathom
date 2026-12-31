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
from contextlib import closing, nullcontext
from urllib.parse import urlsplit

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from core import registry  # noqa: E402
from core.crawl import fetch_all, listing_rows, save_listings  # noqa: E402
from core.db import connect, DB_PATH  # noqa: E402
from core.session import CaptchaHit, GATE_TITLE  # noqa: E402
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


def _export(path):
    if not path:
        return None
    if path.exists() or not path.parent.is_dir() or path.suffix.lower() != ".json":
        raise SystemExit("--output 须指向现有目录内的新 .json 文件")
    return []


def _write_export(path, rows):
    if rows is not None and rows:
        with path.open("x", encoding="utf-8") as fp:
            json.dump(rows, fp, ensure_ascii=False, indent=2, allow_nan=False)
        print(f"导出 {len(rows)} 条挂牌 → {path}")


def cmd_parse_file(args):
    plugin = _pick_list_plugin(args.source)
    export = _export(args.output)
    if args.url or export is not None:
        base = urlsplit(CFG["sources"][plugin.SOURCE]["base"])
        url = urlsplit(args.url)
        if (url.scheme, url.netloc) != (base.scheme, base.netloc) or url.query or url.fragment:
            raise SystemExit("--url 须为对应来源的挂牌页原址，不含查询参数或片段")
    path = Path(args.file)
    html = path.read_text(encoding="utf-8", errors="ignore")
    rows = {} if GATE_TITLE.search(html) else listing_rows(plugin, html, args.url)
    if not rows:
        print("无有效挂牌，可能是登录页、验证页或页面为空")
        return 1
    if export is not None:
        save_listings(None, rows, args.url, export, path.stat().st_mtime)
        _write_export(args.output, export)
        return 0
    with closing(connect()) as conn, conn:
        counts = save_listings(conn, rows, args.url)
    print(f"[{plugin.SOURCE}] 解析 {len(rows)} 条入库（{DB_PATH}），新 {counts['new']} · 调价 {counts['price']} · 无变化 {counts['same']}")
    for r in list(rows.values())[:3]:
        print(f"  {r.get('community_name')} | {r.get('layout')} | {r.get('area_sqm')}㎡ | "
              f"{r.get('total_price_wan')}万 | {r.get('unit_price')}元/㎡ | {r.get('district')}{r.get('bizcircle') or ''} | {r.get('follow_text')}")
    return 0


def cmd_fetch(args):
    import inspect
    plugin = _pick_list_plugin(args.source)
    cfg = CFG["sources"][plugin.SOURCE]
    export = _export(args.output)
    kwargs = {"district": args.district, "page": args.page, "max_pages": args.pages, "export": export}
    if args.community:
        sig = inspect.signature(plugin.fetch_list)
        if "keyword" not in sig.parameters:
            raise SystemExit(f"[{plugin.SOURCE}] 暂不支持按小区关键词采集")
        kwargs["keyword"] = args.community
    try:
        with closing(connect()) if export is None else nullcontext() as conn:
            n, counts = plugin.fetch_list(conn, cfg, **kwargs)
    except (CaptchaHit, ValueError, RuntimeError) as exc:
        print(f"采集已停止，保留此前成功页。{exc}", file=sys.stderr)
        return 2
    finally:
        _write_export(args.output, export)
    if export is not None:
        return 0 if n else 1
    print(f"[{plugin.SOURCE}] 实抓入库 {n} 条（新 {counts['new']} · 调价 {counts['price']} · 无变化 {counts['same']}）")
    return 0 if n else 1


def cmd_fetch_all(args):
    """三源切片战役（逻辑住 core.crawl，服务内定时器共用）；日志落 data/crawl.log"""
    if args.source:
        plugin = _pick_list_plugin(args.source)
        if not CFG["sources"].get(plugin.SOURCE, {}).get("enabled"):
            raise SystemExit(f"[{args.source}] 未启用")
    export = _export(args.output)
    if export is not None:
        totals = fetch_all(CFG, source=args.source, export=export)
        _write_export(args.output, export)
    else:
        (ROOT / "data").mkdir(exist_ok=True)
        with (ROOT / "data" / "crawl.log").open("a", encoding="utf-8") as fp:
            def log(msg):
                print(msg, flush=True)
                print(msg, file=fp, flush=True)

            totals = fetch_all(CFG, log=log, source=args.source)
    if totals["errors"]:
        return 2
    return 0 if totals["rows"] else 1


def cmd_fetch_community(args):
    plugin = registry.registry().get(args.source)
    if not plugin or "community" not in registry.verified_capabilities(plugin):
        raise SystemExit(f"[{args.source}] 不在小区档案面（未声明/未实现 community）")
    cfg = CFG["sources"][plugin.SOURCE]
    conn = connect()
    rec = plugin.fetch_community(conn, cfg, community_id=args.id)
    print(f"[{plugin.SOURCE}] 小区档案入库:", json.dumps(rec, ensure_ascii=False, indent=2)[:600])


def cmd_geocode(args):
    """坐标回填：对缺坐标的房源抓详情页提取（房天下白给坐标），
    并写 community_coords 缓存供其他源小区名借用。幂等可重跑。"""
    from core.session import CaptchaHit
    import core.registry as reg
    conn = connect()
    reg_all = reg.registry()
    todo = conn.execute(
        "SELECT source, url, community_name FROM listing "
        "WHERE (lat IS NULL OR lng IS NULL) AND url IS NOT NULL AND url != ''").fetchall()
    print(f"缺坐标 {len(todo)} 条")
    ok = fail = 0
    for row in todo:
        plugin = reg_all.get(row["source"])
        if not plugin or "fetch_detail_coords" not in dir(plugin):
            continue
        try:
            got = plugin.fetch_detail_coords(CFG["sources"][row["source"]], row["url"],
                                             row["community_name"], conn)
        except CaptchaHit as e:
            print(f"⚠ [{row['source']}] 熔断: {e}")
            break
        except Exception as e:
            print(f"[{row['source']}] {row['community_name']} 失败: {str(e)[:120]}")
            fail += 1
            continue
        if got:
            ok += 1
            print(f"  ✓ {row['community_name']} ({got[0]:.5f},{got[1]:.5f})")
        else:
            fail += 1
    print(f"完成：成功 {ok}，失败 {fail}")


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
    pf.add_argument("--url", default="", help="归档对应的挂牌列表网址，导出时必填")
    fc = sub.add_parser("fetch")
    fc.add_argument("district", nargs="?", default=None)
    fc.add_argument("--page", type=int, default=1)
    fc.add_argument("--pages", type=int, default=1, help="最多翻页数，默认 1")
    fc.add_argument("--source", default=None)
    fc.add_argument("--community", default=None)
    fa = sub.add_parser("fetch-all")
    fa.add_argument("--source", default=None)
    for command in (pf, fc, fa):
        command.add_argument("--output", type=Path, help="仅导出挂牌至新 JSON 文件，不写入数据库")
    fcm = sub.add_parser("fetch-community")
    fcm.add_argument("--source", default="leyoujia")
    fcm.add_argument("--id", default=None)
    sub.add_parser("geocode")
    nl = sub.add_parser("nl")
    nl.add_argument("query")
    sv = sub.add_parser("serve")
    sv.add_argument("--port", type=int, default=8900)
    sv.add_argument("--host", default="0.0.0.0")
    sub.add_parser("export")
    sub.add_parser("status")
    args = p.parse_args()
    return {"sources": cmd_sources, "parse-file": cmd_parse_file, "fetch": cmd_fetch,
     "fetch-all": cmd_fetch_all, "fetch-community": cmd_fetch_community,
     "geocode": cmd_geocode, "nl": cmd_nl,
     "serve": cmd_serve, "export": cmd_export, "status": cmd_status}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main() or 0)
