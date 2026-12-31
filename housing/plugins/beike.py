# -*- coding: utf-8 -*-
"""贝壳插件 —— 2026-11-07 实测：
- pg1 服务端 HTML 直出（2026 版 DOM：houseInfo 顺序=楼层|年代|户型|面积|朝向）
- 小区链接 /xiaoqu/{resblock_id}/ 自带小区硬锚点
- 单价千分位「28,683元/平」；总价 span 带前导空格
- 突发连发 ≥3~4 发触发 hip.ke.com 验证码，且旗存续（冷却期内翻页/详情连坐弹）
  → 频控参数：40~90s 随机间隔 + 冷却 180min（config.json sources.beike）
"""
import json
import re
from html import unescape

from core.crawl import fetch_pages
from core.registry import PluginBase


class BeikePlugin(PluginBase):
    SOURCE = "beike"
    # 声明≠计划：detail（M2 需登录态/Playwright）与 community（小区行情页）
    # 实现处理器后再声明
    CAPABILITIES = frozenset({"list"})
    CHANNELS = frozenset({"sell"})  # /zufang/ 租赁频道实测后再声明
    NEEDS = frozenset({"http"})

    def list_url(self, cfg, district=None, page=1):
        if district and not re.fullmatch(r"[a-z0-9]+", district):
            raise ValueError("贝壳区域仅支持拼音区码")
        path = "/ershoufang/" + (district + "/" if district else "")
        if page > 1:
            path += f"pg{page}"
        return cfg["base"].rstrip("/") + path

    @staticmethod
    def next_page_link(html, page):
        """贝壳归档的分页器只提供模板和页数，不含静态的下一页链接。"""
        match = re.search(r"""page-url=["']([^"']+)["']\s*page-data=(["'])(.*?)\2""", html)
        if not match:
            return None
        try:
            data = json.loads(unescape(match[3]))
            if int(data["curPage"]) == page and int(data["totalPage"]) > page:
                return match[1].replace("{page}", str(page + 1))
        except (KeyError, TypeError, ValueError):
            return None

    @staticmethod
    def _num(m):
        if not m:
            return None
        return float(m.group(1).replace(",", ""))

    def parse_list_html(self, html, url=""):
        """解析列表页 → 房源记录列表（纯函数，可对缓存页离线跑）"""
        recs = []
        for chunk in html.split('<li class="clear">')[1:]:
            chunk = chunk[: chunk.find("</li>")] if "</li>" in chunk else chunk

            m = re.search(r'href="(https?://sz\.ke\.com/ershoufang/(\d+)\.html)"', chunk)
            if not m:
                continue
            rec = {"source": self.SOURCE, "source_listing_id": m.group(2), "url": m.group(1)}

            t = re.search(r'title="([^"]{6,})"', chunk)
            rec["title"] = t.group(1).strip() if t else None

            comm = re.search(r'/xiaoqu/(\d+)/["]?[^>]*>([^<]+)</a>', chunk)
            if comm:
                rec["source_community_id"] = comm.group(1)
                rec["community_name"] = comm.group(2).strip()

            alt = re.search(r'-深圳(.+?)二手房"', chunk)
            if alt:
                dm = re.match(r"([一-龥]{2,3}区)(.*)", alt.group(1))
                if dm:
                    rec["district"] = dm.group(1)
                    if dm.group(2):
                        rec["bizcircle"] = dm.group(2)

            info = re.search(r'<div class="houseInfo">(.*?)</div>', chunk, re.S)
            if info:
                text = re.sub(r"<[^>]+>", "|", info.group(1))
                for p in (re.sub(r"\s+", "", x) for x in text.split("|")):
                    if not p:
                        continue
                    if "楼层" in p or ("共" in p and "层" in p):
                        # 楼层节偶与户型粘连（如「低楼层(共29层)3室2厅」），拆出
                        lm = re.search(r"(\d+室\d+厅)", p)
                        if lm:
                            rec.setdefault("layout", lm.group(1))
                            p = re.sub(r"\d+室\d+厅", "", p)
                        if p:
                            rec["floor_desc"] = p
                    elif re.fullmatch(r"(?:19|20)\d{2}年?", p):
                        rec["build_year"] = p.rstrip("年")
                    elif "室" in p and "厅" in p:
                        rec["layout"] = p
                    elif "平米" in p:
                        rec["area_sqm"] = self._num(re.search(r"([\d,.]+)", p))
                    elif p in ("精装", "简装", "毛坯", "豪装", "中装", "清水"):
                        rec["decoration"] = p
                    elif "电梯" in p:
                        rec["elevator"] = p
                    elif re.fullmatch(r"[东北南西]{1,4}", p):
                        rec.setdefault("orientation", p)

            rec["total_price_wan"] = self._num(
                re.search(r'class="totalPrice[^"]*".{0,200}?<span[^>]*>\s*([\d,.]+)\s*</span>', chunk, re.S)
            )
            rec["unit_price"] = self._num(
                re.search(r'class="unitPrice".{0,200}?<span[^>]*>\s*([\d,.]+)\s*元', chunk, re.S)
            )

            fol = re.search(r'<div class="followInfo">(.*?)</div>', chunk, re.S)
            if fol:
                ftext = re.sub(r"<[^>]+>", "", fol.group(1))
                ftext = re.sub(r"\s+", " ", ftext).strip()
                rec["follow_text"] = ftext
                fm = re.search(r"(\d+)人关注", ftext)
                rec["followers"] = int(fm.group(1)) if fm else None

            recs.append(rec)
        return recs

    def fetch_list(self, conn, cfg, district=None, page=1, **options):
        return fetch_pages(self, conn, cfg, district, page, **options)
