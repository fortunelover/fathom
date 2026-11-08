# -*- coding: utf-8 -*-
"""小红书 Cookie 管家（「看的」配套工具，跑在本机）

用法：
  python xhs_login_keeper.py login     # 弹浏览器窗，扫码登录一次（首次/会话失效时）
  python xhs_login_keeper.py refresh   # 无头保活：还活着就同步 cookie 到本机+NAS；死了自动弹 login 窗
  python xhs_login_keeper.py status    # 只探测不动 cookie

登录真伪判据（2026-11-08 实锤教训）：web_session 有值≠登录成功——扫码页自己就会种
web_session。真判据=隐藏页访问 explore 不被 302 到 /login 且页面有 __INITIAL_STATE__。

设计：
  - 专用浏览器档 data/xhs-profile（持久 user-data-dir），会话常驻，正常几周才失效一次
  - cookie 通过 kande 现有配置接口热写入（POST /api/plugins/xiaohongshu/config），服务零改动零重启
  - 状态落 data/xhs-keeper.json 供人查
  - 不做账密登录（滑块风控，不拿主力号赌）——只扫码
"""
import json
import re
import subprocess
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PROFILE = ROOT / "data" / "xhs-profile"
STATUS = ROOT / "data" / "xhs-keeper.json"
HOME = "https://www.xiaohongshu.com"
# cookie 推送目标：本机 kande + NAS kande（NAS 不通不致命，警告即可）
TARGETS = ["http://127.0.0.1:3010", "http://192.168.5.7:3010"]

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
LOGINISH = re.compile(r"qrcode|扫码登录|login-container|/login\?")
INIT_STATE = re.compile(r"window\.__INITIAL_STATE__")


def cookie_header(cookies):
    pairs = [f"{c['name']}={c['value']}" for c in cookies
             if "xiaohongshu.com" in (c.get("domain") or "")]
    return "; ".join(pairs)


def push(cookie):
    ok, out = [], []
    for base in TARGETS:
        body = json.dumps({"cookie": cookie}).encode("utf-8")
        req = urllib.request.Request(
            base + "/api/plugins/xiaohongshu/config", data=body,
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                (ok if r.status == 200 else out).append(base)
        except Exception as e:
            out.append(f"{base}（{e}）")
    return ok, out


def save_status(state):
    STATUS.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def page_logged_in(page):
    """真判据：当前页不在登录墙且页面有数据块。调用方保证页面已在 xiaohongshu.com。"""
    try:
        url = page.url or ""
        html = page.content()
    except Exception:
        return False
    if "/login" in url or LOGINISH.search(html):
        return False
    return bool(INIT_STATE.search(html))


def harvest_and_push(ctx):
    header = cookie_header(ctx.cookies("https://www.xiaohongshu.com"))
    if not header:
        return 3, "登录态在但没抓到 xiaohongshu.com 域 cookie"
    ok, bad = push(header)
    save_status({"ok": True, "updatedAt": datetime.now().isoformat(timespec="seconds"),
                 "cookieLen": len(header), "pushed": ok, "failed": bad})
    print(f"[keeper] 登录验证通过，cookie {len(header)} 字符 → 已推 {'、'.join(ok) or '无目标成功'}"
          + (f"；失败：{'、'.join(bad)}" if bad else ""))
    return 0, None


def run_login():
    """可见窗给爹扫码 + 隐藏页轮询真验证（双页法）。"""
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(PROFILE), headless=False,
            user_agent=UA, viewport={"width": 1280, "height": 860},
            locale="zh-CN", args=["--disable-blink-features=AutomationControlled"])
        main = ctx.pages[0] if ctx.pages else ctx.new_page()
        main.goto(HOME, wait_until="domcontentloaded", timeout=60000)
        probe = ctx.new_page()   # 隐藏 tab：轮询真验证，不打扰扫码
        deadline = time.time() + 300
        n = 0
        while time.time() < deadline:
            n += 1
            try:
                probe.goto(HOME + "/explore", wait_until="domcontentloaded", timeout=30000)
                probe.wait_for_timeout(1500)
                if page_logged_in(probe):
                    rc, err = harvest_and_push(ctx)
                    ctx.close()
                    return rc if rc else 0
            except Exception as e:
                print(f"[keeper] 探测轮异常（继续等扫码）：{e}")
            if n % 4 == 1:
                print("[keeper] 等待完成扫码……（手机确认后页面会自动跳转，别急着关窗口）")
            time.sleep(5)
        ctx.close()
        return 2


def run_headless():
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(PROFILE), headless=True,
            user_agent=UA, viewport={"width": 1280, "height": 860},
            locale="zh-CN", args=["--disable-blink-features=AutomationControlled"])
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            page.goto(HOME + "/explore", wait_until="domcontentloaded", timeout=60000)
            page.wait_for_timeout(2000)
            if page_logged_in(page):
                rc, err = harvest_and_push(ctx)
                ctx.close()
                return rc if rc == 0 else 4
        except Exception as e:
            print(f"[keeper] 无头探测异常：{e}", file=sys.stderr)
        ctx.close()
        return 2


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "refresh"
    if mode == "login":
        rc = run_login()
        print("[keeper] login 结束 rc=%d" % rc)
        sys.exit(rc)
    if mode in ("refresh", "status"):
        rc = run_headless()
        if mode == "status" or rc != 2:
            sys.exit(0 if rc == 0 else rc)
        # refresh 且会话死了：只记状态不弹窗（免得天天弹骚扰）——设置页会显示失效，
        # 想重扫时手动跑 login 或喊一声。三天没提醒过才弹一次，防彻底遗忘。
        last_pop = None
        if STATUS.exists():
            try:
                last_pop = json.loads(STATUS.read_text(encoding="utf-8")).get("lastPopAt")
            except Exception:
                pass
        due = (last_pop is None) or ((datetime.now() - datetime.fromisoformat(last_pop)).days >= 3)
        if due:
            print("[keeper] 会话失效且满 3 天未提醒，弹窗一次……", file=sys.stderr)
            subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "login"])
            save_status({"ok": False, "updatedAt": datetime.now().isoformat(timespec="seconds"),
                         "lastPopAt": datetime.now().isoformat(timespec="seconds"),
                         "reason": "会话失效（每 3 天最多弹一次登录窗）"})
        else:
            save_status({"ok": False, "updatedAt": datetime.now().isoformat(timespec="seconds"),
                         "reason": "会话失效，等主人手动重扫（login）"})
        sys.exit(2)
    print(__doc__)


if __name__ == "__main__":
    main()
