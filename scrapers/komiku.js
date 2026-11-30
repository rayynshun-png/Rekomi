'use strict';

const https = require('https');
const http = require('http');
const dns = require('dns');
const cheerio = require('cheerio');

const DOMAINS = ['komiku.org', 'komiku.id', 'secure.komikid.org', 'komikid.org'];
const FETCH_PRIORITY = ['komiku.org', 'komiku.id'];
const CANONICAL = 'komiku.org';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const BASE_HEADERS = {
  'User-Agent': UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,image/webp,*/*;q=0.7',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'identity',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
  'DNT': '1'
};

const DOH_PROVIDERS = [
  { host: 'cloudflare-dns.com', ip: '1.1.1.1', path: (d) => '/dns-query?name=' + encodeURIComponent(d) + '&type=A' },
  { host: 'cloudflare-dns.com', ip: '1.0.0.1', path: (d) => '/dns-query?name=' + encodeURIComponent(d) + '&type=A' },
  { host: 'dns.google', ip: '8.8.8.8', path: (d) => '/resolve?name=' + encodeURIComponent(d) + '&type=A' },
  { host: 'dns.google', ip: '8.8.4.4', path: (d) => '/resolve?name=' + encodeURIComponent(d) + '&type=A' },
  { host: 'dns.quad9.net', ip: '9.9.9.9', path: (d) => '/dns-query?name=' + encodeURIComponent(d) + '&type=A' }
];

const DNS_CACHE = new Map();

const BAD_PATH_RE = /\/(genre|tag|category|author|cast|studio|season|label|network|country|year|status|type|pustaka|daftar-komik|wp-json|wp-content|wp-admin)\//i;

function isMangaDetailLink(href) {
  if (!href) return false;
  if (BAD_PATH_RE.test(href)) return false;
  try {
    const u = new URL(href);
    if (!DOMAINS.includes(u.hostname.replace(/^www\./, ''))) return false;
    return /\/manga\/[a-z0-9][a-z0-9-]*\/?$/i.test(u.pathname);
  } catch (e) { return false; }
}

function isChapterLink(href) {
  if (!href) return false;
  if (BAD_PATH_RE.test(href)) return false;
  try {
    const u = new URL(href);
    if (!DOMAINS.includes(u.hostname.replace(/^www\./, ''))) return false;
    return /-chapter-\d|chapter\/\d/i.test(u.pathname);
  } catch (e) { return false; }
}

function nativeResolve(domain) {
  return new Promise((resolve, reject) => {
    dns.lookup(domain, { family: 4 }, (err, addr) => {
      if (err || !addr) reject(err || new Error('no addr'));
      else resolve(addr);
    });
  });
}

function dohViaProvider(provider, domain) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: provider.ip,
      port: 443,
      path: provider.path(domain),
      method: 'GET',
      servername: provider.host,
      headers: { 'Host': provider.host, 'Accept': 'application/dns-json', 'User-Agent': UA },
      timeout: 5000
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const answers = (json.Answer || []).filter(a => a.type === 1);
          if (!answers.length) return reject(new Error('no A record'));
          resolve(answers[0].data);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('doh timeout')));
    req.end();
  });
}

async function resolveDomain(domain) {
  if (DNS_CACHE.has(domain)) return DNS_CACHE.get(domain);
  try {
    const ip = await nativeResolve(domain);
    DNS_CACHE.set(domain, ip);
    return ip;
  } catch (e) {}
  let lastErr = null;
  for (const p of DOH_PROVIDERS) {
    try {
      const ip = await dohViaProvider(p, domain);
      DNS_CACHE.set(domain, ip);
      return ip;
    } catch (e) { lastErr = e; }
  }
  throw new Error('cannot resolve ' + domain + ': ' + (lastErr && lastErr.message));
}

function buildHeaders(host, referer, isJSON) {
  const h = { ...BASE_HEADERS, 'Host': host };
  if (referer) {
    h['Referer'] = referer;
    try {
      const refHost = new URL(referer).hostname.replace(/^www\./, '');
      h['Origin'] = 'https://' + refHost;
      h['Sec-Fetch-Site'] = 'same-origin';
    } catch (e) {}
  } else {
    h['Referer'] = 'https://' + host + '/';
    h['Origin'] = 'https://' + host;
    h['Sec-Fetch-Site'] = 'none';
  }
  if (isJSON) {
    h['Accept'] = 'application/json, text/plain, */*';
    h['Sec-Fetch-Dest'] = 'empty';
    h['Sec-Fetch-Mode'] = 'cors';
    h['X-Requested-With'] = 'XMLHttpRequest';
  }
  return h;
}

function fetchWithIP(domain, path, ip, redirects, referer, isJSON) {
  const max = typeof redirects === 'number' ? redirects : 5;
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: ip,
      port: 443,
      path,
      method: 'GET',
      servername: domain,
      headers: buildHeaders(domain, referer, isJSON),
      timeout: 20000
    }, res => {
      if (res.statusCode === 403) {
        res.resume();
        return reject(new Error('HTTP 403 on ' + domain + path));
      }
      if (res.statusCode === 429) {
        res.resume();
        return reject(new Error('HTTP 429 on ' + domain + path));
      }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && max > 0) {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, 'https://' + domain + path); }
        catch (e) { return reject(new Error('bad redirect')); }
        const nextHost = next.hostname.replace(/^www\./, '');
        if (nextHost !== domain) return resolve(fetchHTML(next.toString(), max - 1, referer));
        return resolve(fetchWithIP(domain, next.pathname + next.search, ip, max - 1, referer, isJSON));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' on ' + domain + path));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('fetch timeout')));
    req.end();
  });
}

async function fetchHTML(url, redirects, referer) {
  const max = typeof redirects === 'number' ? redirects : 5;
  let parsed;
  try { parsed = new URL(url); } catch (e) { throw new Error('invalid url'); }

  const isJSON = /\/wp-json\//i.test(parsed.pathname);
  const host = parsed.hostname.replace(/^www\./, '');

  if (parsed.protocol === 'http:') {
    return await new Promise((resolve, reject) => {
      http.get(url, { headers: buildHeaders(host, referer, isJSON) }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && max > 0) {
          res.resume();
          return resolve(fetchHTML(new URL(res.headers.location, url).toString(), max - 1, referer));
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', c => { data += c; });
        res.on('end', () => resolve(data));
      }).on('error', reject);
    });
  }

  let lastErr = null;
  const hostsToTry = [];
  if (DOMAINS.includes(host)) {
    hostsToTry.push(host);
    for (const d of FETCH_PRIORITY) {
      if (d !== host) hostsToTry.push(d);
    }
  } else {
    hostsToTry.push(...FETCH_PRIORITY);
  }

  for (const h of hostsToTry) {
    try {
      const ip = await resolveDomain(h);
      return await fetchWithIP(h, parsed.pathname + parsed.search, ip, max, referer, isJSON);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('all domains failed');
}

function txt($, el) { return $(el).text().replace(/\s+/g, ' ').trim(); }

function absUrl(href, base) {
  if (!href) return null;
  if (/^https?:\/\//i.test(href)) return href;
  try { return new URL(href, base || ('https://' + CANONICAL)).toString(); } catch (e) { return null; }
}

function normalizeDomain(url) {
  if (!url) return url;
  for (const d of DOMAINS) {
    url = url.replace(new RegExp('https?://' + d.replace(/\./g, '\\.'), 'g'), 'https://' + CANONICAL);
  }
  return url;
}

function isBadImage(src) {
  if (!src) return true;
  return /promosi|promo|banner|iklan|ads|logo|default|placeholder/i.test(src);
}

function cleanTitle(raw) {
  if (!raw) return null;
  return String(raw)
    .replace(/<[^>]+>/g, '')
    .replace(/&#8211;/g, '-')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTitlePrefix(raw) {
  if (!raw) return raw;
  return String(raw).replace(/^Komik\s+/i, '').replace(/^Manga\s+/i, '').trim();
}

function extractChapterNum(url) {
  if (!url) return null;
  const m = url.match(/-chapter-(\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : null;
}

function parseWPResults(data) {
  const results = [];
  const seen = new Set();
  for (const item of data) {
    const rawTitle = (item.title && (item.title.rendered || item.title)) || item.name || item.slug || null;
    let link = item.link || item.url || null;
    if (!rawTitle || !link) continue;
    if (!/^https?:\/\//i.test(link)) link = 'https://' + CANONICAL + (link.startsWith('/') ? '' : '/') + link;
    link = normalizeDomain(link);
    if (seen.has(link)) continue;
    if (!isMangaDetailLink(link)) continue;
    seen.add(link);
    results.push({ title: cleanTitle(rawTitle), link, cover: null });
  }
  return results;
}

function parseHTMLResults($) {
  const results = [];
  const seen = new Set();
  const tryPush = (title, link, cover) => {
    if (!link || seen.has(link)) return;
    if (!isMangaDetailLink(link)) return;
    const t = cleanTitle(title);
    if (!t || t.length < 2) return;
    seen.add(link);
    results.push({ title: t, link: normalizeDomain(link), cover: cover || null });
  };

  $('article, .bge, .bs, .bsx, .listupd > div, .listupd article').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a[href*="/manga/"]').first();
    if (!a.length) return;
    const img = $el.find('img').first();
    const title = txt($, $el.find('h3, h4, .title, .tt h3, .tt h2').first()) || a.attr('title') || txt($, a);
    tryPush(title, absUrl(a.attr('href')), img.attr('src') || img.attr('data-src') || null);
  });

  if (results.length === 0) {
    $('a[href*="/manga/"]').each((_, a) => {
      const $a = $(a);
      const href = absUrl($a.attr('href'));
      if (!href) return;
      tryPush($a.attr('title') || txt($, $a), href, null);
    });
  }
  return results;
}

async function searchViaWP(query) {
  const q = encodeURIComponent(query);
  const endpoints = [
    '/wp-json/wp/v2/manga?search=' + q + '&per_page=20',
    '/wp-json/wp/v2/komik?search=' + q + '&per_page=20',
    '/wp-json/wp/v2/search?search=' + q + '&per_page=20'
  ];
  for (const p of endpoints) {
    const url = 'https://' + CANONICAL + p;
    try {
      const body = await fetchHTML(url);
      let data;
      try { data = JSON.parse(body); } catch (e) { continue; }
      if (!Array.isArray(data) || data.length === 0) continue;
      const results = parseWPResults(data);
      if (results.length > 0) return { query, source: url, count: results.length, results, method: 'wp-rest' };
    } catch (e) {}
  }
  return null;
}

async function searchViaHTML(query) {
  const q = encodeURIComponent(query);
  const paths = ['/?s=' + q, '/pustaka/?s=' + q];
  let best = null;
  for (const p of paths) {
    for (const domain of FETCH_PRIORITY) {
      const url = 'https://' + domain + p;
      try {
        const html = await fetchHTML(url);
        const $ = cheerio.load(html);
        const results = parseHTMLResults($);
        if (results.length > 0 && (!best || results.length > best.count)) {
          best = { query, source: url, count: results.length, results, method: 'html' };
        }
      } catch (e) {}
    }
  }
  return best;
}

async function search(query) {
  if (!query) throw new Error('query required');
  const wp = await searchViaWP(query);
  if (wp) return { fetchedAt: new Date().toISOString(), ...wp };
  const html = await searchViaHTML(query);
  if (html) return { fetchedAt: new Date().toISOString(), ...html };
  return {
    fetchedAt: new Date().toISOString(),
    query, source: null, count: 0, results: [], method: 'none'
  };
}

async function debugSearch(query) {
  const q = encodeURIComponent(query);
  const urls = [
    'https://' + CANONICAL + '/wp-json/wp/v2/manga?search=' + q + '&per_page=20',
    'https://' + CANONICAL + '/?s=' + q
  ];
  const out = [];
  for (const url of urls) {
    try {
      const body = await fetchHTML(url);
      out.push({ url, length: body.length, preview: body.slice(0, 150).replace(/\s+/g, ' ') });
    } catch (e) { out.push({ url, error: e.message }); }
  }
  return out;
}

async function debugManga(url) {
  const html = await fetchHTML(url, 5, 'https://' + CANONICAL + '/');
  const $ = cheerio.load(html);
  const matches = [];
  const selectors = ['table', 'table.inftable', '#Informasi', '.inftable', '#Sinopsis', '#Daftar_Chapter'];
  for (const sel of selectors) {
    const $m = $(sel);
    if ($m.length === 0) continue;
    matches.push({ selector: sel, count: $m.length, sample: $.html($m.first()).slice(0, 1000) });
  }
  return { url, htmlLength: html.length, matches };
}

async function getMangaViaWP(slug) {
  if (!slug) return null;
  const url = 'https://' + CANONICAL + '/wp-json/wp/v2/manga?slug=' + encodeURIComponent(slug);
  try {
    const body = await fetchHTML(url);
    const data = JSON.parse(body);
    if (!Array.isArray(data) || data.length === 0) return null;
    const item = data[0];
    return {
      title: stripTitlePrefix(cleanTitle(item.title && (item.title.rendered || item.title))),
      id: item.id,
      date: item.date,
      modified: item.modified,
      link: normalizeDomain(item.link || ('https://' + CANONICAL + '/manga/' + slug + '/'))
    };
  } catch (e) { return null; }
}

function parseInfo($) {
  const info = {};
  const seen = new Set();

  const set = (key, value) => {
    if (!key || !value) return;
    const k = key.toLowerCase().replace(/[:\s]+$/, '').trim();
    if (!k || k.length > 40) return;
    if (/^(judul|title|sinopsis|description|komik|manga|informasi|info)$/i.test(k)) return;
    if (seen.has(k)) return;
    seen.add(k);
    info[k] = value;
  };

  $('table.inftable tr, #Informasi table tr, .infotable tr').each((_, tr) => {
    const $tr = $(tr);
    const $cells = $tr.find('td, th');
    if ($cells.length < 2) return;
    const key = txt($, $cells.first());
    const $valueCell = $cells.length > 2 ? $cells.eq(1) : $cells.last();
    let value = txt($, $valueCell);
    if ($valueCell.find('a').length) {
      const links = $valueCell.find('a').map((_, a) => txt($, $(a))).get().filter(Boolean);
      if (links.length > 0) value = links.join(', ');
    }
    if (value) set(key, value);
  });

  if (Object.keys(info).length === 0) {
    $('table tr').each((_, tr) => {
      const $tr = $(tr);
      const $cells = $tr.find('td');
      if ($cells.length < 2) return;
      set(txt($, $cells.first()), txt($, $cells.last()));
    });
  }

  return info;
}

function parseManga(html, url) {
  const $ = cheerio.load(html);
  let title = txt($, $('h1').first())
    || cleanTitle($('meta[property="og:title"]').attr('content') || '')
    || txt($, $('title').first());
  title = stripTitlePrefix(title);

  const cover = $('meta[property="og:image"]').attr('content') || null;
  const description = $('meta[property="og:description"]').attr('content') || null;

  const synopsisParts = [];
  $('#Sinopsis p, .sinopsis p, #Sinopsis').each((_, el) => {
    const t = txt($, el);
    if (t && !/^sinopsis$/i.test(t) && t.length > 20) synopsisParts.push(t);
  });
  const synopsis = synopsisParts.length ? synopsisParts.join('\n\n') : description;

  const info = parseInfo($);

  const chapters = [];
  const seen = new Set();
  $('#Daftar_Chapter tr, .eplister ul li').each((_, tr) => {
    const $tr = $(tr);
    const a = $tr.find('td.judulseries a, a[href*="chapter"], a[href*="-chapter-"]').first();
    if (!a.length) return;
    const href = absUrl(a.attr('href'));
    if (!href || seen.has(href)) return;
    if (!isChapterLink(href)) return;
    seen.add(href);
    chapters.push({
      title: txt($, a),
      link: normalizeDomain(href),
      date: txt($, $tr.find('td.tanggalseries, .epl-date')).replace(/\u00a0/g, ' ').trim() || null
    });
  });

  return { source: normalizeDomain(url), title, cover, synopsis, description, info, chapters };
}

function parseChapter(html, url) {
  const $ = cheerio.load(html);
  const title = txt($, $('h1').first()) || txt($, $('title').first());

  const currentNum = extractChapterNum(url);
  const seriesMatch = url.match(/\/([a-z0-9-]+?)-chapter-\d+/i);
  const seriesSlug = seriesMatch ? seriesMatch[1] : null;

  const images = [];
  const seen = new Set();
  $('#Baca_Komik img, #readerarea img, img[src*="/upload"]').each((_, img) => {
    const $img = $(img);
    const src = $img.attr('src') || $img.attr('data-src');
    if (!src) return;
    if (isBadImage(src)) return;
    if (!/\.(webp|jpg|jpeg|png)(\?|$)/i.test(src)) return;
    const abs = absUrl(src);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    images.push({ index: images.length + 1, url: abs, alt: $img.attr('alt') || null });
  });

  let prev = null, next = null;
  const allChapters = [];

  $('a[href*="chapter"], a[href*="-chapter-"]').each((_, a) => {
    const $a = $(a);
    const href = absUrl($a.attr('href'));
    if (!href || !isChapterLink(href)) return;
    const num = extractChapterNum(href);
    const text = txt($, $a).toLowerCase();
    const cls = ($a.attr('class') || '').toLowerCase();
    const link = normalizeDomain(href);
    if (num !== null) allChapters.push({ num, title: txt($, $a), link });

    if (!prev && (/prev|sebelum|kembali|«|‹|←/.test(text) || /prev|sebelum/.test(cls))) prev = { title: txt($, $a), link };
    if (!next && (/next|berikut|lanjut|»|›|→/.test(text) || /next|berikut/.test(cls))) next = { title: txt($, $a), link };
  });

  if (currentNum !== null && seriesSlug) {
    if (!prev) {
      const lowerChapters = allChapters.filter(c => c.num < currentNum).sort((a, b) => b.num - a.num);
      if (lowerChapters.length > 0) prev = { title: lowerChapters[0].title, link: lowerChapters[0].link };
      else if (currentNum > 1) prev = { title: 'Chapter ' + (currentNum - 1), link: normalizeDomain('https://' + CANONICAL + '/' + seriesSlug + '-chapter-' + (currentNum - 1) + '/') };
    }
    if (!next) {
      const higherChapters = allChapters.filter(c => c.num > currentNum).sort((a, b) => a.num - b.num);
      if (higherChapters.length > 0) next = { title: higherChapters[0].title, link: higherChapters[0].link };
      else next = { title: 'Chapter ' + (currentNum + 1), link: normalizeDomain('https://' + CANONICAL + '/' + seriesSlug + '-chapter-' + (currentNum + 1) + '/') };
    }
  }

  return { source: normalizeDomain(url), title, totalImages: images.length, images, prev, next };
}

function fillChapterGaps(chapters, seriesSlug) {
  if (chapters.length === 0 || !seriesSlug) return chapters;

  const nums = new Set(chapters.map(c => extractChapterNum(c.link)).filter(n => n !== null));
  if (nums.size === 0) return chapters;

  const maxListed = Math.max(...nums);

  for (let n = maxListed; n >= 1; n--) {
    if (nums.has(n)) continue;
    chapters.push({
      title: 'Chapter ' + n,
      link: normalizeDomain('https://' + CANONICAL + '/' + seriesSlug + '-chapter-' + n + '/'),
      date: null,
      synthesized: true
    });
  }

  chapters.sort((a, b) => {
    const an = extractChapterNum(a.link);
    const bn = extractChapterNum(b.link);
    if (an === null && bn === null) return 0;
    if (an === null) return 1;
    if (bn === null) return -1;
    return bn - an;
  });

  return chapters;
}

async function getManga(url, opts = {}) {
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('valid manga URL required');
  const parsed = new URL(url);
  const slugMatch = parsed.pathname.match(/\/manga\/([a-z0-9-]+)/i);
  const slug = slugMatch ? slugMatch[1] : null;

  let wpData = null;
  if (slug) wpData = await getMangaViaWP(slug);

  let lastErr = null;
  const targets = [];
  if (slug) targets.push('https://' + CANONICAL + '/manga/' + slug + '/');
  targets.push(url);

  for (const target of targets) {
    try {
      const html = await fetchHTML(target, 5, 'https://' + CANONICAL + '/');
      const parsedManga = parseManga(html, target);
      if (slug && parsedManga.chapters.length > 0) {
        parsedManga.chapters = fillChapterGaps(parsedManga.chapters, slug);
      }
      const result = {
        fetchedAt: new Date().toISOString(),
        ...parsedManga,
        via: wpData ? 'html+wp' : 'html'
      };
      if (opts.skipSynthesized) {
        result.chapters = result.chapters.filter(c => !c.synthesized);
      }
      result.totalChapters = result.chapters.length;
      return result;
    } catch (e) { lastErr = e; }
  }

  if (wpData) {
    return {
      fetchedAt: new Date().toISOString(),
      source: wpData.link,
      title: wpData.title,
      cover: null, synopsis: null, description: null,
      info: { id: wpData.id, slug, date: wpData.date, modified: wpData.modified },
      totalChapters: 0, chapters: [],
      via: 'wp-only',
      warning: 'HTML fetch failed: ' + (lastErr && lastErr.message)
    };
  }

  throw lastErr || new Error('all domains failed for manga detail');
}

async function getChapter(url) {
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('valid chapter URL required');
  const parsed = new URL(url);
  let lastErr = null;
  for (const domain of FETCH_PRIORITY) {
    try {
      const fallbackUrl = 'https://' + domain + parsed.pathname;
      const html = await fetchHTML(fallbackUrl, 5, 'https://' + domain + '/');
      return { fetchedAt: new Date().toISOString(), ...parseChapter(html, fallbackUrl) };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('all domains failed for chapter');
}

module.exports = {
  // ---- metadata yang dibaca oleh scrapers/index.js ----
  id: 'komiku',
  name: 'Komiku',
  hosts: DOMAINS,
  referer: 'https://' + CANONICAL + '/',
  suggest: ['lookism', 'solo leveling', 'one piece', 'tower of god', 'jujutsu kaisen', 'blue lock', 'kaiju no 8', 'boruto'],
  mangaLinkFromChapter(url) {
    const m = String(url).match(/\/([a-z0-9-]+?)-chapter-\d/i);
    return m ? 'https://' + CANONICAL + '/manga/' + m[1] + '/' : null;
  },

  // ---- fungsi wajib ----
  search, getManga, getChapter,

  // ---- opsional (dipakai server untuk proxy gambar bila DNS diblokir) ----
  resolveDomain,

  // ---- helper internal / debug ----
  debugSearch, debugManga, fetchHTML, parseManga, parseChapter, fillChapterGaps
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const positional = args.slice(1).filter(a => !a.startsWith('--'));
  const flags = args.filter(a => a.startsWith('--'));
  const arg = positional[0];
  const skipSynth = flags.includes('--skip-synth');

  const run = async () => {
    if (cmd === 'search') return await search(arg);
    if (cmd === 'manga') return await getManga(arg, { skipSynthesized: skipSynth });
    if (cmd === 'chapter') return await getChapter(arg);
    if (cmd === 'dns') return { domain: arg, ip: await resolveDomain(arg) };
    if (cmd === 'debug-search') return await debugSearch(arg);
    if (cmd === 'debug-manga') return await debugManga(arg);
    return {
      error: 'unknown command',
      usage: [
        'node komiku.js search "lookism"',
        'node komiku.js manga <manga-url> [--skip-synth]',
        'node komiku.js chapter <chapter-url>',
        'node komiku.js dns <domain>',
        'node komiku.js debug-search "query"',
        'node komiku.js debug-manga <manga-url>'
      ]
    };
  };
  run().then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(e => { console.log(JSON.stringify({ error: e.message }, null, 2)); process.exit(1); });
}
