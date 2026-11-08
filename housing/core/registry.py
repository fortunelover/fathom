# -*- coding: utf-8 -*-
"""插件注册表：目录扫描发现 + 能力声明核验 + 功能面分发。

正典（继承 VaultAI 规则 10/11/43）：
- 能力声明 = 通行证：声明且实现处理器，才出现在对应功能面
- 声明≠计划：只声明已实现的能力，虚报自动降级为不可见
- 宿主零源知识：本文件不 import 任何具体插件，只按协议办事
"""
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugins"

# 能力 → 处理器方法名（协议表）
HANDLERS = {
    "list": "fetch_list",        # 房源列表采集
    "detail": "fetch_detail",    # 房源详情
    "community": "fetch_community",  # 小区档案/行情
    "notes": "fetch_notes",      # 口碑笔记（小红书类）
}


class PluginBase:
    SOURCE: str = ""
    CAPABILITIES: frozenset = frozenset()  # 声明的能力 ⊆ HANDLERS
    CHANNELS: frozenset = frozenset()      # sell / rent
    NEEDS: frozenset = frozenset()         # http / playwright / cookie


def _discover_classes():
    import importlib
    mods = []
    for p in sorted(PLUGIN_DIR.glob("*.py")):
        if p.name.startswith("_"):
            continue
        mods.append(importlib.import_module(f"plugins.{p.stem}"))
    found = []
    for mod in mods:
        for attr in dir(mod):
            obj = getattr(mod, attr)
            if isinstance(obj, type) and issubclass(obj, PluginBase) and obj is not PluginBase and obj.SOURCE:
                found.append(obj)
    return found


_REGISTRY = None


def registry():
    global _REGISTRY
    if _REGISTRY is None:
        _REGISTRY = {cls.SOURCE: cls() for cls in _discover_classes()}
    return _REGISTRY


def verified_capabilities(plugin):
    """声明 ∩ 有处理器 = 真实可见能力"""
    return {c for c in plugin.CAPABILITIES if callable(getattr(plugin, HANDLERS.get(c, ""), None))}


def sources_for(capability, channel=None):
    """某功能面可见的插件：未声明（或虚报）该能力的插件一律不出现"""
    out = []
    for name, plugin in registry().items():
        if capability in verified_capabilities(plugin):
            if channel and channel not in plugin.CHANNELS:
                continue
            out.append(plugin)
    return out
