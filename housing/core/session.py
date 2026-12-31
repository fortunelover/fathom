# -*- coding: utf-8 -*-
"""通用礼貌爬取件：随机间隔 + UA 池 + cookie 持久化 + 验证码熔断 + 原始页留档。
插件自取用——频控参数由各插件自己的 config 节给出（域知识住插件侧）。"""
import json
import random
import re
import time
from datetime import datetime
from http.cookiejar import LWPCookieJar
from pathlib import Path

from .db import DATA_DIR, RAW_DIR, now_iso

UA_POOL = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
]

CAPTCHA_MARK = re.compile(r"captcha|verify|hip\.ke\.com|check\.3g\.fang\.com", re.I)
GATE_TITLE = re.compile(r"<title\b[^>]*>[^<]*(?:登录|登陆|验证码|安全验证|访问验证|人机验证|访问受限|异常访问|验证中心|请稍后访问|access denied)", re.I)


class CaptchaHit(Exception):
    """命中验证码 → 触发冷却期，冷却期内拒绝一切请求保 IP"""


def _load_state():
    path = DATA_DIR / "state.json"
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"cooldown": {}, "last_hit": {}}


def _save_state(state):
    DATA_DIR.mkdir(exist_ok=True)
    (DATA_DIR / "state.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


class PoliteSession:
    def __init__(self, source, cfg):
        self.source = source
        self.min_i = float(cfg.get("min_interval_sec", 40))
        self.max_i = float(cfg.get("max_interval_sec", 90))
        self.cooldown_min = int(cfg.get("cooldown_min", 180))
        self.state = _load_state()

        cd = self.state.get("cooldown", {}).get(source, 0)
        if time.time() < cd:
            remain = int((cd - time.time()) / 60) + 1
            raise CaptchaHit(f"[{source}] 处于访问冷却期（剩约 {remain} 分钟）")

        try:
            import requests
        except ImportError:
            raise SystemExit("缺依赖：pip install requests")

        self.s = requests.Session()
        self.s.headers["User-Agent"] = random.choice(UA_POOL)
        jar_path = DATA_DIR / f"cookies_{source}.txt"
        self.jar = LWPCookieJar(str(jar_path))
        if Path(jar_path).exists():
            try:
                self.jar.load(ignore_discard=True, ignore_expires=True)
                self.s.cookies = self.jar
            except Exception:
                pass

    def _persist(self):
        try:
            self.jar.save(ignore_discard=True, ignore_expires=True)
        except Exception:
            pass

    def _hit_captcha(self, url, reason="访问验证"):
        until = time.time() + self.cooldown_min * 60
        self.state.setdefault("cooldown", {})[self.source] = until
        self.state.setdefault("last_hit", {})[self.source] = now_iso()
        _save_state(self.state)
        raise CaptchaHit(f"[{self.source}] {reason}，停止访问并冷却 {self.cooldown_min} 分钟")

    def get(self, url, referer=None, kind="list", name=None, conn=None):
        last = self.state.get("last_hit", {}).get(self.source + "_req_ts", 0)
        wait = random.uniform(self.min_i, max(self.min_i, self.max_i)) - (time.time() - last)
        if wait > 0:
            time.sleep(wait)
        time.sleep(random.uniform(3, 8))
        headers = {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "same-origin" if referer else "none",
            "Sec-Fetch-User": "?1",
        }
        if referer:
            headers["Referer"] = referer
        try:
            # Never follow list redirects into login or challenge pages.
            r = self.s.get(url, headers=headers, timeout=30, allow_redirects=kind != "list")
        finally:
            self.state.setdefault("last_hit", {})[self.source + "_req_ts"] = time.time()
            _save_state(self.state)
        final = str(r.url)
        captcha = CAPTCHA_MARK.search(final) or any(
            CAPTCHA_MARK.search(str(h.url)) for h in getattr(r, "history", [])
        )
        if (kind == "list" and 300 <= r.status_code < 400) or r.status_code in (401, 403, 429):
            self._hit_captcha(url, f"重定向或访问受限（HTTP {r.status_code}）")
        if captcha:
            self._hit_captcha(url)
        if r.encoding and r.encoding.lower() == "iso-8859-1":
            r.encoding = "utf-8"
        text = r.text
        # 内容级验证码壳：200 状态但小壳页含验证标记（贝壳实测 1161B 壳 vs 正常 200KB+）
        if GATE_TITLE.search(text):
            self._hit_captcha(url, "需要登录或验证")
        if len(text) < 10000 and CAPTCHA_MARK.search(text):
            self._hit_captcha(url)
        if r.status_code >= 400:
            raise RuntimeError(f"[{self.source}] HTTP {r.status_code}: {url}")
        self._persist()
        self.save_raw(kind, name or re.sub(r"[^0-9A-Za-z_-]+", "-", url)[-60:], text, url, conn=conn)
        return text

    def save_raw(self, kind, name, text, url, conn=None):
        day_dir = RAW_DIR / self.source / datetime.now().strftime("%Y%m%d")
        day_dir.mkdir(parents=True, exist_ok=True)
        path = day_dir / f"{datetime.now().strftime('%H%M%S')}-{kind}-{name}.html"
        path.write_text(text, encoding="utf-8", errors="ignore")
        if conn is not None:
            conn.execute(
                "INSERT INTO raw_html (source, kind, url, path, fetched_at) VALUES (?,?,?,?,?)",
                (self.source, kind, url, str(path), now_iso()),
            )
        return path
