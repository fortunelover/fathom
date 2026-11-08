# -*- coding: utf-8 -*-
"""AI 能力层：走本机 LiteLLM router :4001（Anthropic 协议）"""
import json
import os

import requests

_AI = {}


def load(cfg):
    _AI.update(cfg["ai"])


def ask(prompt, system=None, model=None, max_tokens=1024):
    base = _AI["base_url"]
    headers = {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": os.environ.get(_AI.get("api_key_env", "HR_API_KEY"), "sk-house-radar-local"),
    }
    body = {
        "model": model or _AI.get("fast_model", "glm-5.3-flash"),
        "max_tokens": max_tokens,
        "messages": [{"role": "user", "content": prompt}],
    }
    if system:
        body["system"] = system
    r = requests.post(f"{base}/v1/messages", headers=headers, json=body, timeout=120)
    r.raise_for_status()
    data = r.json()
    return "".join(b.get("text", "") for b in data.get("content", []))


NL2FILTER_SYSTEM = """你是房源检索条件解析器。把用户的自然语言找房需求转成 JSON，只输出 JSON 不要多余文字：
{"districts": ["行政区中文名"], "min_total_wan": 数字或null, "max_total_wan": 数字或null,
 "rooms": [整数卧室数], "min_area": 数字或null, "max_area": 数字或null,
 "orientation_contains": "字符串或null", "keywords": ["其他关键词"]}
深圳行政区：南山、福田、罗湖、宝安、龙岗、龙华、盐田、光明、坪山、大鹏。总价单位=万元。
没有提及的字段填 null 或空数组。"""


def nl2filter(text):
    raw = ask(f"找房需求：{text}", system=NL2FILTER_SYSTEM)
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0:
        raise ValueError(f"AI 未返回 JSON：{raw[:200]}")
    return json.loads(raw[start : end + 1])
