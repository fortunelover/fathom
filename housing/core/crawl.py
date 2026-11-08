# -*- coding: utf-8 -*-
"""采集战役：CLI（run.py fetch-all）与服务内定时器共用"""
import datetime

from . import registry
from .db import connect
from .session import CaptchaHit


def fetch_all(cfg, log=print):
    """每个启用源按 config 的 districts 切片逐页慢速抓；
    单源熔断(验证码)即断该源续跑其他源。"""
    log(f"==== fetch-all 开跑 {datetime.datetime.now():%Y-%m-%d %H:%M:%S} ====")
    conn = connect()
    total_n = total_new = total_price = 0
    for name in sorted(registry.registry()):
        plugin = registry.registry()[name]
        if "list" not in registry.verified_capabilities(plugin):
            continue
        src_cfg = cfg["sources"].get(name) or {}
        if not src_cfg.get("enabled"):
            continue
        slices = src_cfg.get("districts") or [None]
        names = src_cfg.get("district_names") or {}
        got = 0
        for d in slices:
            label = names.get(d, d) if d else "全城"
            try:
                n, counts = plugin.fetch_list(conn, src_cfg, district=d)
            except CaptchaHit as e:
                log(f"[{name}] ⚠ 熔断，跳过该源剩余切片: {e}")
                break
            except Exception as e:
                log(f"[{name}] {label} 失败: {str(e)[:160]}")
                continue
            got += n
            total_n += n
            total_new += counts["new"]
            total_price += counts["price"]
            log(f"[{name}] {label} +{n}（新 {counts['new']} · 调价 {counts['price']} · 无变化 {counts['same']}）源内累计 {got}")
    log(f"==== fetch-all 完成: 当页 {total_n}，新挂牌 {total_new}，调价 {total_price} ====")
