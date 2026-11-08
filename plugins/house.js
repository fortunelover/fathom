'use strict';
/* Fathom 源插件：房源（看房雷达引擎代理位）
 * 爹 2026-11-08 拍板：看房看车合成一个产品——HouseRadar 当房源引擎（采集+聚合纵向：
 * 调价流/小区归一），「看的」当呈现墙（横向一面看）。关系复刻 VaultAI↔Gleaner。
 *
 * 本插件是薄代理：search 位关键词（支持自然语言，如「龙岗 300万内 两房」）→
 * HouseRadar GET /api/nl（引擎侧 AI 解析筛选+查库）→ 归一成通用 Item 卡。
 * 引擎地址可配（本机默认 8900；NAS 部署时填 http://houseradar:8900）。
 * 域词（户型/总价/朝向）全住本插件与 fieldHints，宿主零域词。
 */
const { makeItem } = require('./base');

const DEFAULT_BASE = 'http://127.0.0.1:8900';
const SOURCE_LABEL = { beike: '贝壳', leyoujia: '乐有家', fang: '房天下' };

const plugin = {
  id: 'house',
  name: '房源',
  version: '0.1.0',
  roles: ['search'],
  kinds: ['card'],

  canHandle() { return false; },   // 纯 search 位：不认领任何链接

  configSchema: {
    base: {
      type: 'string', title: '服务地址',
      hint: '看房雷达引擎地址；本机默认 http://127.0.0.1:8900，NAS 部署填 http://houseradar:8900',
      default: DEFAULT_BASE,
    },
  },

  fieldHints: [
    { key: 'total_price_wan', label: '总价(万)', type: 'number' },
    { key: 'unit_price', label: '单价(元/㎡)', type: 'number' },
    { key: 'area_sqm', label: '面积(㎡)', type: 'number' },
    { key: 'layout', label: '户型', type: 'string' },
    { key: 'orientation', label: '朝向', type: 'string' },
    { key: 'floor_desc', label: '楼层', type: 'string' },
    { key: 'build_year', label: '建成年份', type: 'string' },
    { key: 'engine_source', label: '数据源', type: 'string' },
  ],

  async resolve({ input, mode, config, fetcher }) {
    if (mode !== 'search') throw new Error('房源源只支持关键词/自然语言找房（如「龙岗 300万内 两房」）');
    const base = String((config && config.base) || DEFAULT_BASE).replace(/\/+$/, '');
    const q = String(input || '').trim();
    if (!q) throw new Error('找房关键词是空的');

    let res, data;
    try {
      res = await fetcher(base + '/api/nl?q=' + encodeURIComponent(q), { accept: 'application/json' });
      data = res.json();
    } catch (e) {
      throw new Error('房源引擎连不上（' + base + '）：' + ((e && e.message) || e) + '——先启动看房雷达服务（run.py serve）');
    }
    const rows = (data && Array.isArray(data.rows) && data.rows) || (Array.isArray(data) && data) || [];
    if (!rows.length) {
      const f = data && data.filter ? JSON.stringify(data.filter) : '';
      throw new Error('没找到匹配房源' + (f ? '（筛选：' + f + '，换个说法试试，如「南山 500万内 三房」）' : ''));
    }
    return rows.slice(0, 30).map(r => {
      const eng = String(r.source || '');
      const price = r.total_price_wan != null ? Number(r.total_price_wan) : null;
      const unit = r.unit_price != null ? Number(r.unit_price) : null;
      const bits = [];
      if (price != null) bits.push(price + '万');
      if (unit) bits.push(Math.round(unit) + '元/㎡');
      if (r.district) bits.push(r.district);
      else if (r.bizcircle) bits.push(r.bizcircle);
      if (r.floor_desc) bits.push(r.floor_desc);
      if (r.orientation) bits.push(r.orientation + '向');
      return makeItem('house', 'card', {
        url: r.url || (base + '/#listing-' + (r.id || '')),
        title: (r.community_name || r.title || '房源') + (r.layout ? ' · ' + r.layout : '') + (r.area_sqm ? ' · ' + r.area_sqm + '㎡' : ''),
        desc: (r.title && r.community_name ? r.title.slice(0, 40) + '｜' : '') + bits.join(' · '),
        author: SOURCE_LABEL[eng] || eng,
        stats: (r.followers != null ? { followers: Number(r.followers) } : {}),
        media: [],
        raw: null,
        extra: {
          total_price_wan: price,
          unit_price: unit,
          area_sqm: r.area_sqm != null ? Number(r.area_sqm) : null,
          layout: r.layout || null,
          orientation: r.orientation || null,
          floor_desc: r.floor_desc || null,
          build_year: r.build_year != null ? String(r.build_year) : null,
          engine_source: SOURCE_LABEL[eng] || eng,
        },
      });
    });
  },
};

module.exports = plugin;
