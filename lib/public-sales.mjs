import { setTimeout as sleep } from 'node:timers/promises';
import { cleanCommunityName, parseFangDeals } from './house-community.js';

const fang = 'https://sz.esf.fang.com';
const origins = new Set([fang, 'https://sz.centanet.com']);
const limit = 5 * 1024 * 1024;

function allowedList(value) {
  const url = new URL(value);
  if (!origins.has(url.origin) || url.username || url.password || url.search || url.hash ||
      !url.pathname.startsWith('/chengjiao/') || !url.pathname.endsWith('/')) {
    throw new Error('仅允许深圳中原和房天下的公开成交列表');
  }
  return url;
}

// Public HTML only. Never attach the browser's session or follow redirects into a login flow.
export async function fetchPage(value) {
  const url = allowedList(value);
  const response = await fetch(url.href, {
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  const type = response.headers.get('content-type') || '';
  if (response.status !== 200 || !/^(text\/html|application\/xhtml\+xml)\b/i.test(type) ||
      Number(response.headers.get('content-length')) > limit || !response.body) {
    await response.body?.cancel();
    throw new Error('公开成交页不可用，已停止采集（HTTP ' + response.status + '）');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('公开成交页超过大小限制');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  const charset = /charset\s*=\s*["']?([a-z0-9-]+)/i.exec(type + ' ' + bytes.toString('latin1', 0, 2048))?.[1];
  const encoding = /^(?:gbk|gb2312|gb18030)$/i.test(charset) ? 'gb18030' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

function checkFang(html) {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  if (/验证|登录|受限|禁止|异常|拦截|频繁|请稍后|访问限制/.test(title) ||
      /请先登录|登录后(?:查看|访问)|验证后访问|访问过于频繁|check\.3g\.fang\.com\/captcha/i.test(html) ||
      (html.length < 15000 && /captcha|verify|验证码|安全验证/i.test(html))) {
    throw new Error('房天下需要登录、验证或已限流，已停止采集');
  }
  if ((title && !/深圳.*成交.*房天下/.test(title)) ||
      (!/\/chengjiao\/\d+_\d+_\d+\.htm/.test(html) && !/暂无|未找到|没有找到|共找到\s*0\s*套/.test(html))) {
    throw new Error('未识别到深圳房天下成交列表');
  }
}

// Follow only the site's actual next link, retaining the original community and page number.
function nextFang(html, current, name, page) {
  for (const link of html.matchAll(/<a\b[^>]*\shref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (link[2].replace(/<[^>]+>/g, '').trim() !== '下一页') continue;
    try {
      const target = allowedList(new URL(link[1], current));
      if (target.origin !== fang) continue;
      const path = decodeURIComponent(target.pathname);
      const prefix = '/chengjiao/i3' + page;
      if ([prefix + '-kw' + name + '/', prefix + '/kw' + name + '/',
        '/chengjiao/kw' + name + '/i3' + page + '/'].includes(path)) return target.href;
    } catch { /* Ignore malformed or off-site links. */ }
  }
}

export async function collectFang({
  fetchPage: read = fetchPage, community, maxPages = 3, onProgress = () => {}, pause = sleep,
  today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
} = {}) {
  if (typeof community !== 'string') throw new TypeError('请指定房天下小区名称');
  const name = cleanCommunityName(community);
  if (typeof read !== 'function' || !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500) {
    throw new TypeError('需要公开页面读取函数和 1 至 500 的总页数');
  }
  let url = fang + '/chengjiao/kw' + encodeURIComponent(name) + '/';
  const rows = [], seen = new Set();
  for (let page = 1; url && page <= maxPages; page++) {
    if (page > 1) await pause(3200);
    const before = rows.length;
    let html;
    try {
      html = await read(url);
      checkFang(html);
      for (const row of parseFangDeals(html, name, today).deals) {
        if (seen.has(row.url)) continue;
        seen.add(row.url);
        rows.push(row);
      }
    } catch (error) {
      await onProgress({ url, page, count: 0, total: rows.length, stopped: true, error: error.message });
      if (!rows.length) throw error;
      break;
    }
    const count = rows.length - before;
    await onProgress({ url, page, count, total: rows.length });
    if (!count) break;
    url = nextFang(html, url, name, page + 1);
  }
  return rows;
}
