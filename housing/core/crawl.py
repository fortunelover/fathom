# -*- coding: utf-8 -*-
"""挂牌采集。CLI 和定时器共用分页、去重、按页提交及熔断逻辑。"""
import datetime
import math
import re
from contextlib import closing, nullcontext
from html import unescape
from urllib.parse import urljoin

from . import registry
from .db import connect, upsert_listing
from .session import CaptchaHit, PoliteSession

NEXT_LINK = re.compile(r"""<a\b[^>]*?\shref\s*=\s*["']([^"']+)["'][^>]*>\s*下一页\s*</a>""", re.I)
CST = datetime.timezone(datetime.timedelta(hours=8))


def listing_rows(plugin, html, url):
    """缺价、无来源或同页重复记录都不能覆盖原挂牌和价格流水。"""
    rows = {}
    for rec in plugin.parse_list_html(html, url):
        key = (rec.get("source"), rec.get("source_listing_id"))
        if key[0] != plugin.SOURCE or not key[1] or not rec.get("url") or not rec.get("community_name"):
            continue
        prices = (rec.get("total_price_wan"), rec.get("unit_price"))
        if all(isinstance(v, (int, float)) and math.isfinite(v) and v > 0 for v in prices):
            rows.setdefault(key, rec)
    return rows


def save_listings(conn, rows, url, export=None, observed_at=None):
    """export 为列表时只生成挂牌快照，不接触 SQLite。时间均为观察时间。"""
    counts = dict(new=0, price=0, same=0)
    if export is not None:
        ts = datetime.datetime.fromtimestamp(observed_at, CST) if observed_at is not None else datetime.datetime.now(CST)
        stamp = ts.isoformat(timespec="seconds")
        export.extend({**row, "source_page": url, "first_seen": stamp, "last_seen": stamp} for row in rows.values())
    else:
        for row in rows.values():
            _, change = upsert_listing(conn, row)
            counts[change] += 1
    return counts


def fetch_pages(plugin, conn, cfg, district=None, page=1, *, keyword=None,
                max_pages=1, seen=None, export=None, log=print, on_page=None):
    """每次只翻当前切片，须有与本切片下一页完全一致的站内链接。"""
    if type(page) is not int or page < 1 or type(max_pages) is not int or not 1 <= max_pages <= 100:
        raise ValueError("起始页需为正整数，每个切片可采集 1 到 100 页")
    if seen is None:
        seen = set()
    previous = []
    total = 0
    counts = dict(new=0, price=0, same=0)
    options = {"keyword": keyword} if keyword is not None else {}
    url = plugin.list_url(cfg, district, page, **options)
    tag = re.sub(r"[^\w-]", "_", str(keyword or district or "all"))
    for number in range(page, page + max_pages):
        label = f"[{plugin.SOURCE}] {tag} 第 {number} 页"
        session = PoliteSession(plugin.SOURCE, cfg)
        with conn if conn is not None else nullcontext():
            html = session.get(url, referer=cfg["base"], kind="list", name=f"{tag}-pg{number}", conn=conn)
            rows = listing_rows(plugin, html, url)
            if not rows:
                log(f"{label} 无有效挂牌，停止翻页")
                break
            ids = set(rows)
            # 有的站点只更换少量推荐位，主体仍是首屏。双方均高度重叠才视为重复。
            if any(len(ids & old) >= 0.8 * max(len(old), len(ids)) for old in previous):
                log(f"{label} 重复页，停止翻页")
                break
            previous.append(ids)
            fresh = {k: v for k, v in rows.items() if k not in seen}
            changes = save_listings(conn, fresh, url, export)
        seen.update(fresh)
        total += len(fresh)
        for kind in counts:
            counts[kind] += changes[kind]
        if on_page:
            on_page(len(fresh), changes)
        log(f"{label} 去重后 {len(fresh)} 条")
        if number + 1 == page + max_pages:
            break
        expected = plugin.list_url(cfg, district, number + 1, **options)
        links = [unescape(link) for link in NEXT_LINK.findall(html)]
        template = getattr(plugin, "next_page_link", None)
        if template:
            links.append(template(html, number))
        if not any(urljoin(url, link) == expected for link in links if link):
            log(f"{label} 无匹配的下一页链接，停止翻页")
            break
        url = expected
    return total, counts


def slices(cfg):
    areas = [*cfg.get("districts", []), *cfg.get("bizcircles", [])]
    communities = cfg.get("communities", [])
    if not areas and not communities:
        areas = [None]
    for area in dict.fromkeys(areas):
        yield {"district": area}
    for keyword in dict.fromkeys(str(i) for i in communities):
        yield {"keyword": keyword}


def fetch_all(cfg, log=print, source=None, export=None):
    """登录、验证或重定向即停止该源，保留已完成页并继续其他源。"""
    log(f"==== fetch-all 开跑 {datetime.datetime.now():%Y-%m-%d %H:%M:%S} ====")
    totals = dict(rows=0, new=0, price=0, same=0, errors=0)

    def accumulate(n, changes):
        totals["rows"] += n
        for key, count in changes.items():
            totals[key] += count

    with closing(connect()) if export is None else nullcontext() as conn:
        for name, plugin in sorted(registry.registry().items()):
            if source and name != source:
                continue
            src_cfg = cfg["sources"].get(name) or {}
            if "list" not in registry.verified_capabilities(plugin) or not src_cfg.get("enabled"):
                continue
            seen = set()
            for part in slices(src_cfg):
                try:
                    plugin.fetch_list(conn, src_cfg, **part, max_pages=src_cfg.get("max_pages", 1),
                                      seen=seen, export=export, on_page=accumulate, log=log)
                except CaptchaHit as exc:
                    totals["errors"] += 1
                    log(f"[{name}] 熔断，停止此源剩余切片 {exc}")
                    break
                except Exception as exc:
                    totals["errors"] += 1
                    log(f"[{name}] {part} 失败 {str(exc)[:160]}")
    detail = "仅导出" if export is not None else f"新 {totals['new']}，调价 {totals['price']}，无变化 {totals['same']}"
    log(f"==== fetch-all 完成，去重后 {totals['rows']} 条，{detail}，异常 {totals['errors']} 次 ====")
    return totals
