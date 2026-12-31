const origin = 'https://sz.centanet.com';
const districts = ['nanshan', 'longhua', 'baoan', 'futian', 'luohu', 'longgang', 'guangming', 'pingshan'];
const roots = [...districts, 'hongshan', 'shangtang', 'longhuazhongxin', 'qianhai', 'huaqiaocheng']
  .map(area => origin + '/chengjiao/' + area + '/');

function listUrl(value) {
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password || url.search || url.hash ||
      !/^\/chengjiao\/(?:[a-z]{2,36}\/)?(?:g[1-9]\d{0,3}\/)?$/.test(url.pathname))
    throw new Error('仅允许深圳中原公开成交列表');
  return url;
}

const decode = s => s.replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const text = s => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function checkPage(html) {
  const title = text(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  if (/验证|登录|受限|禁止|异常|访问限制|拦截|请求频繁|请稍后/.test(title) ||
      (html.length < 15000 && /captcha|请先登录|验证后访问|访问过于频繁/i.test(html)))
    throw new Error('深圳中原需要验证或已限流，已停止采集');
  if (!/深圳.*二手房成交记录/.test(title)) throw new Error('非深圳中原成交列表');
}

export function parseCentanet(html, url) {
  const sourceUrl = listUrl(url).href;
  checkPage(html);
  const rows = [];
  for (const block of html.split(/<div\s+class=["']estate-item\s+clearfix["']\s*>/i).slice(1)) {
    const title = block.match(/<h4\s+class=["']house-title["']\s*>([\s\S]*?)<\/h4>/i)?.[1] || '';
    const path = title.match(/href=["'](\/xiaoqu\/xq-[a-z0-9]+\/)["']/i)?.[1];
    const name = text(title);
    const specs = text(block.match(/<p\s+class=["']house-name\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    const parts = specs.match(/^(\d+室(?:\d+厅)?(?:\d+卫)?)\s*\|\s*([\d.]+)(?:平米?|㎡)$/);
    const floor = block.match(/<p\s+class=["']house-txt\s+fl\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
    const when = floor.match(/<span\s+class=["']house-txt-time["']>\s*(20\d\d\/\d\d\/\d\d)\s*<\/span>/)?.[1];
    const money = text(block.match(/<p\s+class=["']price-nub\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    const value = money.match(/^(\d+(?:\.\d{1,4})?)万(?:元)?$/)?.[1];
    const region = text(block.match(/<p\s+class=["']house-txt\s+house-txtB["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    if (!name || !path || !when || !parts || !value || !/^(?:龙华|南山|福田|罗湖|宝安|龙岗|光明|坪山|盐田|大鹏)/.test(region)) continue;
    if (/挂牌|报价|法拍|拍卖|起拍|未成交|估值|参考价|租金|出租|首付|单价|待定|车位/.test(text(block.split(/<\/div>\s*<\/div>/)[0]))) continue;
    const date = when.replaceAll('/', '-');
    const area = Number(parts[2]), price = Number(value);
    if (!(area >= 1 && area <= 1000 && price >= 1 && price <= 100000) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) continue;
    // Validate against embedded estate metadata when present. Never recover hidden prices from it.
    const raw = title.match(/\bdata-compare="([^"]+)"/)?.[1];
    let rounded = false;
    if (raw) {
      let meta;
      try { meta = JSON.parse(decode(raw)); } catch { continue; }
      if (meta?.EstateName !== name || !Number.isFinite(meta.SalePrice) ||
          parseFloat(meta.GArea) !== area) continue;
      // Some pages round to whole 万. Retain only the precision printed on the page.
      if (Math.abs(meta.SalePrice - price * 10000) > 0.01) {
        if (!Number.isInteger(price) || Math.round(meta.SalePrice / 10000) !== price) continue;
        rounded = true;
      }
    }
    const details = [...floor.matchAll(/<span>\s*([^<>]+?)\s*<\/span>/g)].map(m => text(m[1]));
    const spec = [parts[1], ...details].join(' · ');
    // These tail values included likely decimal-place errors in Shenzhen list data.
    // Preserve the displayed amount but route the row to manual review.
    const needsReview = price / area < 1 || price / area > 30;
    rows.push({
      group: 'house', kind: 'reported-sale', verified: !needsReview, city: '深圳', name, spec,
      dateBasis: 'exact', date, area, price, source: '深圳中原地产', url: sourceUrl,
      extraUrls: [origin + path],
      quote: [name, spec, parts[2] + '平', when, '成交 ' + money].join(' · '),
      note: region.replace(/\s*-\s*/, ' · ') + '。中原及其他来源的公开成交记录，未经网签核验。' +
        (rounded ? '列表总价按整万元显示。' : '') +
        (needsReview ? '折算单价偏离较大，请人工复核。' : ''),
    });
  }
  return rows;
}

function nextPage(html, url) {
  const current = Number(url.pathname.match(/\/g(\d+)\/$/)?.[1] || 1);
  const pager = html.match(/<div\s+class=["']pager-inner["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const area = url.pathname.replace(/\/g\d+\/$/, '/');
  for (const link of pager.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([^<]*)<\/a>/gi)) {
    if (link[1] === area + 'g' + (current + 1) + '/' &&
        [String(current + 1), '下一页'].includes(link[2].trim())) return origin + link[1];
  }
}

// Breadth first: each district gets its first page before the larger ones advance.
// On a block, send the caller the reason and keep rows from earlier pages only.
export async function collectCentanet({
  fetchPage, urls = roots, maxPages = roots.length, onProgress = () => {},
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchPage !== 'function' || !Array.isArray(urls) ||
      !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500)
    throw new TypeError('需要公开页面读取函数、网址列表和 1 至 500 的总页数');
  const queue = [...new Set(urls.map(url => listUrl(url).href))];
  const visited = new Set(), seen = new Set(), result = [];
  while (queue.length && visited.size < maxPages) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    if (visited.size) await pause(3200);
    visited.add(url);
    let html, rows;
    try {
      html = await fetchPage(url);
      rows = parseCentanet(html, url);
    } catch (error) {
      await onProgress({ url, page: visited.size, count: 0, total: result.length,
        stopped: true, error: error.message });
      if (!result.length) throw error;
      break;
    }
    const before = result.length;
    for (const row of rows) {
      const key = JSON.stringify([row.name, row.date, row.price, row.area, row.spec]);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(row);
    }
    const count = result.length - before;
    await onProgress({ url, page: visited.size, count, total: result.length });
    if (!count) continue;
    const next = nextPage(html, listUrl(url));
    if (next && !visited.has(next)) queue.push(next);
  }
  return result;
}

